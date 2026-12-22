import { randomBytes } from 'node:crypto';
import {
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  timingSafeStringEqual,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { docparserServiceError } from '../lib/errors';
import { spec } from '../spec';

const parserIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const documentIdSchema = z.string().regex(/^[A-Za-z0-9]{1,128}$/);
const dateSchema = z.iso.datetime({ offset: true });
const userConfigSchema = z.object({
  parserId: parserIdSchema.describe(
    'Parser ID from Settings > API in the watched Docparser inbox.'
  )
});
const registrationSchema = userConfigSchema.extend({
  secret: z.string().regex(/^[a-f0-9]{64}$/)
});
// https://help.docparser.com/hc/en-us/articles/16254969281300-What-meta-data-is-included
const payloadSchema = z.object({
  document_id: documentIdSchema,
  processed_at: dateSchema,
  file_name: z.string().nullish(),
  remote_id: z.string().nullish(),
  page_count: z.number().int().nonnegative().nullish()
});
const outputSchema = z.object({
  parserId: parserIdSchema,
  documentId: documentIdSchema,
  processedAt: dateSchema,
  fileName: z.string().optional(),
  remoteId: z.string().optional(),
  pageCount: z.number().int().nonnegative().optional()
});
const eventSchema = outputSchema.extend({ kind: z.literal('document_parsed') });
const routingMatcher = (parserId: string) => ({ parserId });
const eventId = ({ parserId, documentId, processedAt }: z.infer<typeof outputSchema>) =>
  `docparser:${parserId}:${documentId}:${processedAt}`;

export const documentEvents = triggerGroup(spec, {
  key: 'document_events',
  name: 'Parsed Document Events',
  description: 'Receive a notification when a Docparser inbox finishes parsing a document.',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      // https://help.docparser.com/hc/en-us/articles/16254950012308-How-do-Advanced-Webhooks-work
      setup: async ctx => {
        const secret = randomBytes(32).toString('hex');
        return {
          webhookSetupDocument: [
            'Enter the Parser ID from your Docparser inbox under **Settings > API**, then complete this setup before saving or testing the URL in Docparser.',
            '',
            'Each registration watches one parser, and a connection uses one manual registration. To watch another parser, configure a separate registration and connection.',
            '',
            'In the same inbox, choose **Integrations > Webhooks > Advanced Webhook**. Use **POST**, **JSON**, and **Once per document**. Keep the `document_id` and `processed_at` metadata fields in the body.',
            '',
            `Target URL: \`${ctx.input.webhookUrl}\`. Use the receive URL from the completed registration if it differs.`,
            '',
            'Enter these **Additional Headers** on separate lines, replacing `<parser-id>` with the same Parser ID:',
            '',
            `\`\`\`\nx-docparser-parser: <parser-id>\nx-docparser-secret: ${secret}\n\`\`\``
          ].join('\n'),
          partialWebhookRegistrationPayload: { secret }
        };
      },
      finish: async ctx => ({
        webhookRegistrationPayload: parseWithServiceError(
          registrationSchema,
          {
            parserId: ctx.input.userWebhookRegistrationPayload.parserId,
            secret: ctx.input.partialWebhookRegistrationPayload.secret
          },
          'Invalid Docparser webhook setup. Enter the inbox Parser ID and start setup again if needed.'
        )
      })
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `docparser_webhook_${reason}`;
        ctx.warn({ message: code });
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return reject('registration_invalid', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const { parserId, secret } = saved.data;
      if (!timingSafeStringEqual(secret, request.headers.get('x-docparser-secret'))) {
        return reject('secret_invalid', 401);
      }
      if (request.headers.get('x-docparser-parser') !== parserId) {
        return reject('parser_mismatch', 403);
      }
      let raw: unknown;
      try {
        raw = JSON.parse(
          new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer())
        );
      } catch {
        return reject('body_invalid', 400);
      }
      const parsed = payloadSchema.safeParse(raw);
      if (!parsed.success) return reject('payload_invalid', 400);
      const doc = parsed.data;
      const payload = {
        kind: 'document_parsed' as const,
        parserId,
        documentId: doc.document_id,
        processedAt: new Date(doc.processed_at).toISOString(),
        fileName: doc.file_name ?? undefined,
        remoteId: doc.remote_id ?? undefined,
        pageCount: doc.page_count ?? undefined
      };
      return {
        events: [
          { payload, idempotencyKey: eventId(payload), matchers: [routingMatcher(parserId)] }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    const parsers = await new Client({ token: ctx.auth.token }).listParsers();
    return [...new Set(parsers.map(parser => parser.parserId))]
      .filter(id => parserIdSchema.safeParse(id).success)
      .map(routingMatcher);
  })
  .build();

export const documentParsed = SlateTrigger.create(spec, {
  key: 'document_parsed',
  name: 'Document Parsed',
  description: 'A document has completed parsing in the watched Docparser inbox.'
})
  .triggerGroup(documentEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['parserId', 'documentId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ auth, input: { kind: _kind, ...output } }) => {
    // The setup header is operator-configured, not provider-issued. Confirm
    // the document belongs to the routed parser with the connection's API key.
    const results = await new Client({ token: auth.token }).getParsedDataByDocument(
      output.parserId,
      output.documentId
    );
    if (!results.some(result => result?.document_id === output.documentId)) {
      throw docparserServiceError(
        'The parsed document is not accessible in the selected inbox.'
      );
    }
    return { type: 'document.parsed', id: eventId(output), output };
  })
  .build();
