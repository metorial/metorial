import { randomBytes } from 'node:crypto';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { FormsiteClient } from '../lib/client';
import { spec } from '../spec';

const event = 'result_completed';
const target = z.object({
  server: z.string().regex(/^fs\d+$/),
  userDir: z.string().min(1),
  formDir: z.string().regex(/^[A-Za-z0-9_-]+$/)
});
const handshake = z.string().regex(/^[a-f0-9]{64}$/);
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
const registration = target.extend({ url: httpsUrl, handshakeKey: handshake });
const identify = (value: z.infer<typeof target>) =>
  JSON.stringify([value.server, value.userDir, value.formDir]);
const account = (config: { server: string; userDir: string }) => ({
  server: config.server.trim(),
  userDir: config.userDir.trim()
});

const result = z.looseObject({
  id: z.string().regex(/^\d+$/),
  date_finish: z.iso.datetime().optional(),
  items: z.array(
    z.looseObject({
      id: z.string(),
      position: z.number(),
      value: z.string().optional(),
      values: z
        .array(
          z.looseObject({
            value: z.string(),
            position: z.number(),
            other: z.string().optional()
          })
        )
        .optional()
    })
  )
});
const output = z.object({ formDir: target.shape.formDir, resultId: result.shape.id, result });
const payload = output.extend({ type: z.literal(event), id: z.string().min(1) });
const envelope = z.object({
  handshake_key: z.unknown().optional(),
  results: z.unknown().optional()
});

const wrongTarget = () => createApiServiceError('The Formsite webhook target did not match.');
const invalidHook = () =>
  createApiServiceError('Formsite did not confirm the requested webhook URL, event, and key.');

export const formResultEvents = triggerGroup(spec, {
  key: 'form_results',
  name: 'Form Results',
  eventSchema: payload
})
  .webhook({
    autoRegistration: {
      async webhookTargetList(ctx) {
        if (ctx.input.pageToken != null) {
          throw createApiServiceError('Formsite form discovery does not accept a page token.');
        }
        const scope = account(ctx.config);
        const forms = await new FormsiteClient({
          ...scope,
          token: ctx.auth.token
        }).listForms();
        const targets = new Map(
          forms.map(form => {
            const formTarget = parseWithServiceError(
              target,
              { ...scope, formDir: form.formDir },
              'Formsite returned an invalid form directory.'
            );
            const webhookTargetIdentifier = identify(formTarget);
            return [
              webhookTargetIdentifier,
              {
                webhookTargetIdentifier,
                webhookTargetPayload: formTarget,
                name: form.name || form.formDir,
                metadata: { url: form.publishUrl },
                targetOwnership: 'multi_user' as const
              }
            ] as const;
          })
        );
        return { targets: [...targets.values()], nextPageToken: null };
      },
      async webhookRegister(ctx) {
        const saved = parseWithServiceError(
          target,
          ctx.input.webhookTargetPayload,
          'Invalid Formsite webhook target.'
        );
        const scope = account(ctx.config);
        const url = parseWithServiceError(
          httpsUrl,
          ctx.input.webhookUrl,
          'Provide a valid HTTPS webhook URL.'
        );
        if (
          saved.server !== scope.server ||
          saved.userDir !== scope.userDir ||
          identify(saved) !== ctx.input.webhookTargetIdentifier
        )
          throw wrongTarget();

        const client = new FormsiteClient({ ...scope, token: ctx.auth.token });
        if ((await client.getForm(saved.formDir)).formDir !== saved.formDir)
          throw wrongTarget();

        const handshakeKey = randomBytes(32).toString('hex');
        const find = async () =>
          (await client.listWebhooks(saved.formDir)).filter(hook => hook.url === url);
        const confirmed = (hook: { url: string; event: string; handshakeKey?: string }) =>
          hook.url === url &&
          hook.event === event &&
          timingSafeStringEqual(handshakeKey, hook.handshakeKey);
        const existing = await find();
        if (existing.length !== 0) {
          // POST upserts by URL. An existing registration cannot prove ownership
          // with the new key for this attempt; leave it untouched.
          throw createApiServiceError(
            'A Formsite webhook already uses this URL. Choose an unused webhook URL.'
          );
        }
        let failure: unknown;
        try {
          const created = await client.createOrUpdateWebhook(saved.formDir, {
            url,
            event,
            handshakeKey
          });
          if (!confirmed(created)) failure = invalidHook();
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (
            typeof status === 'number' &&
            status >= 400 &&
            status < 500 &&
            status !== 408 &&
            status !== 409
          ) {
            throw error;
          }
          failure = error;
        }

        if (failure) {
          const exact = await find();
          const hook = exact.length === 1 ? exact[0] : undefined;
          if (!hook || !confirmed(hook)) {
            // Only remove a mismatched hook when the fresh key proves this attempt wrote it.
            if (hook && timingSafeStringEqual(handshakeKey, hook.handshakeKey)) {
              await client.deleteWebhook(saved.formDir, url);
            }
            throw failure;
          }
        }
        return {
          webhookRegistrationIdentifier: url,
          webhookRegistrationPayload: { ...saved, url, handshakeKey }
        };
      },
      async webhookUnregister(ctx) {
        const saved = parseWithServiceError(
          registration,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Formsite webhook.'
        );
        const scope = account(ctx.config);
        if (scope.server !== saved.server || scope.userDir !== saved.userDir)
          throw wrongTarget();
        const client = new FormsiteClient({ ...scope, token: ctx.auth.token });
        const find = async () =>
          (await client.listWebhooks(saved.formDir)).filter(hook => hook.url === saved.url);
        const current = await find();
        if (current.length === 0) return;
        if (
          current.length !== 1 ||
          !timingSafeStringEqual(saved.handshakeKey, current[0]?.handshakeKey)
        ) {
          throw invalidHook();
        }
        try {
          await client.deleteWebhook(saved.formDir, saved.url);
        } catch (error) {
          if (getUpstreamErrorStatus(error) !== 404 || (await find()).length !== 0)
            throw error;
        }
      }
    },
    async process(ctx) {
      const request = ctx.input.request;
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `formsite_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers });
      };
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST') return reject('invalid_method', 405, { Allow: 'POST' });
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('invalid_json', 400);
      }
      const body = envelope.safeParse(raw);
      if (!body.success) return reject('invalid_payload', 400);
      const key = handshake.safeParse(body.data.handshake_key);
      // Formsite echoes the unique key in the body, but does not sign it or
      // supply a delivery timestamp or explicit form identity.
      if (!key.success || !timingSafeStringEqual(saved.data.handshakeKey, key.data)) {
        return reject('invalid_handshake_key', 401);
      }
      const parsedResults = z.array(result).safeParse(body.data.results);
      if (!parsedResults.success) return reject('invalid_payload', 400);
      const formDir = saved.data.formDir;
      const results = new Map(parsedResults.data.map(item => [item.id, item]));
      return {
        events: [...results.values()].map(item => {
          const id = JSON.stringify([identify(saved.data), item.id]);
          return {
            payload: { type: event, id, resultId: item.id, formDir, result: item },
            matchers: [],
            idempotencyKey: id
          };
        }),
        response: { status: 200 }
      };
    }
  })
  // Automatic webhook routing uses the verified registration and target subscription.
  .routingMatchers(async () => [])
  .build();

export const resultCompleted = SlateTrigger.create(spec, {
  key: event,
  name: 'Form Result Completed'
})
  .triggerGroup(formResultEvents)
  .input(payload)
  .output(output)
  .eventAttributes(['formDir', 'resultId'])
  .matches(value => payload.safeParse(value).success)
  .map(async ({ input: { id, formDir, resultId, result } }) => ({
    type: 'result.completed',
    id,
    output: { formDir, resultId, result }
  }))
  .build();
