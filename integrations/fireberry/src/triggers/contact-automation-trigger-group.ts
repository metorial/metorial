import {
  buildApiServiceError,
  createApiServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const guid = z.guid().toLowerCase();
const configSchema = z.object({
  userId: guid
    .meta({ title: 'Fireberry user ID' })
    .describe('GUID of the Fireberry user whose API token is connected.'),
  secret: z
    .string()
    .regex(/^[A-Fa-f0-9]{64}$/)
    .meta({ title: 'Webhook secret' })
    .describe('A unique 64-character hexadecimal secret used only for this automation.')
});
const eventSchema = z.object({ contactId: guid });
const userField = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/);
const contactSchema = z.object({
  contactid: guid,
  firstname: z.string().nullish(),
  lastname: z.string().nullish()
});
const matcher = (userId: string) => ({ userId });
const eventId = (contactId: string) => `contact.created:${contactId}`;

async function getRoutingUser(client: Client) {
  const users = await client.listRecords('crmuser', 1, 1);
  const primaryKey = userField.safeParse(users?.PrimaryKey);
  if (!primaryKey.success) {
    throw createApiServiceError('Fireberry did not return the Users object primary key.');
  }
  const name = primaryKey.data;
  const page = await client.queryV3({
    objectType: 9,
    fields: [{ name }],
    filter: [{ type: 'AND', conditions: [{ fieldName: name, operator: 'userid' }] }],
    pageSize: 2,
    pageNumber: 1
  });
  const parsed = z
    .object({
      data: z.array(z.record(z.string(), z.unknown())).length(1),
      pageNumber: z.literal(1),
      isLastPage: z.literal(true)
    })
    .safeParse(page);
  const row = parsed.success ? parsed.data.data[0] : undefined;
  const id = guid.safeParse(row?.[name] ?? row?._id);
  if (!id.success) {
    throw createApiServiceError(
      'Fireberry could not identify the connected user. Check Users read access.'
    );
  }
  return id.data;
}

export const contactAutomation = triggerGroup(spec, {
  key: 'contact_automation',
  name: 'Contact Automation',
  description: 'Receive a new-contact notification from a Fireberry automation.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: configSchema,
      fullConfigSchema: configSchema,
      setup: async ctx => ({
        webhookSetupDocument: [
          'Use a tenant registration restricted to the intended Fireberry connection. Its user must have read access to Users and to the contacts they want to receive.',
          'Enter that Fireberry user’s GUID, available in the URL of their user record, and a new random 64-character hexadecimal secret. Finish this setup before enabling or testing the automation.',
          'Have a Fireberry administrator create a Contact automation with **When: Contact is created**. Restrict access to this automation’s settings to trusted administrators; the header value is a credential.',
          `Under **Then > Webhook**, choose \`POST\`, URL \`${ctx.input.webhookUrl}\`, and headers \`Content-Type: application/json\` and \`X-Webhook-Secret: <your secret>\`. Never paste your Fireberry API token into the automation.`,
          'Send `{"contactId":"{[!contactid]}"}` as the body. Use the field picker to insert the current Contact’s ID between the quotation marks; do not include other fields.',
          'Save and activate the automation. To stop delivery, deactivate or remove it in Fireberry.'
        ].join('\n\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = configSchema.safeParse({
          ...ctx.input.partialWebhookRegistrationPayload,
          ...ctx.input.userWebhookRegistrationPayload
        });
        if (!parsed.success) {
          throw createApiServiceError(
            'Enter the Fireberry user GUID and a 64-character hexadecimal webhook secret.'
          );
        }
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number) => {
        ctx.warn({ message: 'Fireberry automation delivery ignored', reason });
        return skipWebhook(`fireberry_webhook_${reason}`, {
          status,
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const registration = configSchema.safeParse(webhookRegistrationPayload);
      if (!registration.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST') return reject('method_not_allowed', 405);
      if (
        !timingSafeStringEqual(
          registration.data.secret,
          request.headers.get('X-Webhook-Secret')
        )
      ) {
        return reject('secret_invalid', 401);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('json_invalid', 400);
      }
      const payload = eventSchema.safeParse(raw);
      if (!payload.success) return reject('payload_invalid', 400);
      // The automation has no sender identity beyond its own secret, which
      // binds it to the saved user. Only the contact reference is routed.
      return {
        events: [
          {
            payload: payload.data,
            matchers: [matcher(registration.data.userId)],
            idempotencyKey: eventId(payload.data.contactId)
          }
        ],
        response: { status: 200 }
      };
    }
  })
  .routingMatchers(async ctx => [matcher(await getRoutingUser(new Client(ctx.auth.token)))])
  .build();

export const contactCreated = SlateTrigger.create(spec, {
  key: 'contact_created',
  name: 'Contact Created',
  description: 'Receive a new Fireberry contact you have permission to read.'
})
  .triggerGroup(contactAutomation)
  .input(eventSchema)
  .output(
    z.object({
      contactId: guid,
      firstName: z.string().nullish(),
      lastName: z.string().nullish()
    })
  )
  .eventAttributes(['contactId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const contactId = ctx.input.contactId;
    // Automation privileges and contact visibility do not imply API visibility.
    // Read as the receiving connection and fail closed on 403, 404, or a mismatch.
    let raw: unknown;
    try {
      raw = await new Client(ctx.auth.token).getRecord('contact', contactId);
    } catch (error) {
      throw buildApiServiceError(error, {
        providerLabel: 'Fireberry',
        reason: 'fireberry_contact_visibility_check_failed'
      });
    }
    const record = contactSchema.safeParse(raw);
    if (!record.success || record.data.contactid !== contactId) {
      throw createApiServiceError('Fireberry did not return the requested contact.');
    }
    return {
      id: eventId(contactId),
      type: 'contact.created',
      output: {
        contactId: record.data.contactid,
        firstName: record.data.firstname,
        lastName: record.data.lastname
      }
    };
  })
  .build();
