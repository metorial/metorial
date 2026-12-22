import {
  createApiServiceError,
  parseWithServiceError,
  pruneSeenEntries,
  SlateTrigger,
  seenEntryKey,
  seenEntrySchema,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

let maxEntries = 1_000;
let bindingId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,255}$/);
let selectionSchema = z.object({
  proxyBindingId: bindingId.describe('Proxy email with email browsing enabled.')
});
let output = z.object({
  proxyBindingId: bindingId,
  receivedEmailId: z.string().min(1),
  recipientEmail: z.string(),
  senderEmail: z.string(),
  subject: z.string(),
  attachmentsCount: z.number().int().nonnegative(),
  createdAt: z.string().min(1)
});
let eventSchema = output.extend({ source: z.literal('received_email') });
let checkpoint = selectionSchema.extend({
  seen: z.array(seenEntrySchema).max(maxEntries),
  floor: seenEntrySchema.optional()
});
type Event = z.infer<typeof eventSchema>;
let eventType = 'email.received';
let eventId = (row: z.infer<typeof output>) =>
  `${eventType}:${row.proxyBindingId}:${encodeURIComponent(row.receivedEmailId)}`;
let connection = (token: string) => seenEntryKey(`proxiedmail:connection:${token}`);

export let receivedEmailEvents = triggerGroup(spec, {
  key: 'received_emails',
  name: 'Received Emails',
  selectionSchema,
  eventSchema
})
  .selectionOptions({
    proxyBindingId: {
      list: async ({ input, auth }) => {
        if (input.pageToken != null) {
          throw createApiServiceError(
            'ProxiedMail proxy email discovery does not support page tokens.'
          );
        }
        let query = input.query?.trim().toLowerCase();
        let { bindings } = await new Client({ token: auth.token }).listProxyEmails();
        return {
          options: bindings
            // The documented list response can omit is_browsable.
            .filter(
              binding =>
                binding.isBrowsable !== false &&
                bindingId.safeParse(binding.proxyBindingId).success
            )
            .filter(
              binding =>
                !query ||
                binding.proxyAddress.toLowerCase().includes(query) ||
                binding.proxyBindingId.toLowerCase().includes(query)
            )
            .map(binding => ({ value: binding.proxyBindingId, label: binding.proxyAddress })),
          nextPageToken: null
        };
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      let selected = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a browsable ProxiedMail proxy email.'
      );
      let previous =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              ctx.input.state,
              'The saved ProxiedMail checkpoint is invalid.'
            );
      if (previous && previous.proxyBindingId !== selected.proxyBindingId) {
        throw createApiServiceError(
          'The ProxiedMail checkpoint belongs to a different proxy email.'
        );
      }
      let rows = await new Client({ token: ctx.auth.token }).listReceivedEmails(
        selected.proxyBindingId
      );
      let merged = new Map(previous?.seen.map(entry => [entry.key, entry]));
      let candidates = new Map<string, Event>();
      let floor = previous?.floor;
      for (let { isProcessed, ...row } of rows) {
        if (!isProcessed) continue;
        let payload = parseWithServiceError(
          eventSchema,
          { ...row, ...selected, source: 'received_email' },
          'ProxiedMail returned invalid received email metadata.'
        );
        // Compare documented offset-free creation times without using the local timezone.
        let at = Date.parse(
          row.createdAt.replace(/^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2})$/, '$1T$2Z')
        );
        if (!Number.isFinite(at))
          throw createApiServiceError('ProxiedMail returned an invalid email creation date.');
        let key = seenEntryKey(eventId(payload));
        if (
          merged.has(key) ||
          (floor && (at < floor.at || (at === floor.at && key > floor.key)))
        )
          continue;
        merged.set(key, { key, at });
        candidates.set(key, payload);
      }
      let seen = pruneSeenEntries(merged.values(), {
        cutoff: Number.NEGATIVE_INFINITY,
        maxEntries,
        onOverflow: dropped =>
          ctx.warn(`proxiedmail_poll_snapshot_limit: ${dropped} older rows omitted`)
      });
      let events = previous
        ? seen
            .slice()
            .reverse()
            .flatMap(({ key }) => {
              let payload = candidates.get(key);
              return payload ? [{ payload, idempotencyKey: eventId(payload) }] : [];
            })
        : [];
      return {
        events,
        updatedState: {
          ...selected,
          seen,
          floor: merged.size > maxEntries ? seen.at(-1) : floor
        }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [{ connection: connection(auth.token) }])
  .build();

export let emailReceived = SlateTrigger.create(spec, {
  key: 'email_received',
  name: 'Email Received',
  description:
    'Triggers for processed messages received by the selected browsable proxy email.'
})
  .triggerGroup(receivedEmailEvents)
  .input(eventSchema)
  .output(output)
  .eventAttributes(['proxyBindingId', 'receivedEmailId', 'recipientEmail', 'senderEmail'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { source: _, ...row } }) => ({
    type: eventType,
    id: eventId(row),
    output: row
  }))
  .build();
