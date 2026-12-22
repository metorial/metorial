import { Buffer } from 'node:buffer';
import { timingSafeEqual } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  skipWebhook,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const secret = z.string().trim().min(8).optional();
const userConfigSchema = z.object({
  apiKey: z
    .string()
    .trim()
    .min(1)
    .describe('The same API key as the connection, used to route events to it.'),
  postSecret: secret.describe('Secret of the "New post" webhook.'),
  commentSecret: secret.describe('Secret of the "New comment" webhook.'),
  npsSecret: secret.describe('Secret of the "New NPS score" webhook.')
});
const registrationSchema = z.object({
  connection: z.string(),
  postSecret: secret,
  commentSecret: secret,
  npsSecret: secret
});
const text = z.string().nullish();
const flexible = z.union([z.string(), z.number()]).nullish();
const person = {
  userId: flexible,
  userEmail: text,
  userFirstName: text,
  userLastName: text,
  userCustomAttributes: z.record(z.string(), z.unknown()).nullish()
};
const itemSchemas = {
  post: z.object({
    id: z.union([z.string(), z.number()]),
    title: z.string(),
    date: text,
    category: text,
    content: text,
    language: text,
    postUrl: text,
    linkUrl: text
  }),
  comment: z.object({
    date: z.string(),
    text: z.string(),
    postTitle: text,
    url: text,
    ...person
  }),
  nps: z.object({
    date: z.string(),
    score: z.coerce.number(),
    feedback: text,
    url: text,
    refUrl: text,
    ...person
  })
};
const eventSchema = z.object({
  kind: z.enum(['post', 'comment', 'nps']),
  eventId: z.string(),
  data: z.record(z.string(), z.unknown())
});
const sameSecret = (expected: string | undefined, received: string) => {
  if (!expected) return false;
  let a = Buffer.from(expected);
  let b = Buffer.from(received);
  return a.length === b.length && timingSafeEqual(a, b);
};

export const beamerEvents = triggerGroup(spec, {
  key: 'beamer_events',
  name: 'Beamer Events',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema,
      fullConfigSchema: registrationSchema,
      async setup({ input }) {
        return {
          webhookSetupDocument: [
            `1. In Beamer, create a webhook for each event you want (**New post**, **New comment**, **New NPS score**), all with the endpoint \`${input.webhookUrl}\`.`,
            '2. Open each saved webhook, copy its secret, and enter it in the matching field here together with your Beamer API key.',
            '3. Complete this setup before publishing or testing events. Delete the webhooks in Beamer to stop deliveries.'
          ].join('\n\n'),
          partialWebhookRegistrationPayload: {}
        };
      },
      async finish({ input }) {
        let { apiKey, ...secrets } = parseWithServiceError(
          userConfigSchema,
          input.userWebhookRegistrationPayload,
          'Enter your Beamer API key and the secret of each Beamer webhook.'
        );
        if (!secrets.postSecret && !secrets.commentSecret && !secrets.npsSecret)
          throw createApiServiceError('Enter the secret of at least one Beamer webhook.');
        return {
          webhookRegistrationPayload: { connection: seenEntryKey(apiKey), ...secrets }
        };
      }
    },
    async process(ctx) {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number) => {
        const code = `beamer_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, body: '' });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const received = request.headers.get('beamer-webhook-secret') ?? '';
      const kind = (['post', 'comment', 'nps'] as const).find(name =>
        sameSecret(saved.data[`${name}Secret`], received)
      );
      if (!kind) return skip('secret_invalid', 401);
      let body: unknown;
      try {
        body = await request.json();
      } catch {
        return skip('json_invalid', 400);
      }
      if (!Array.isArray(body)) return skip('body_invalid', 400);
      const events = body.flatMap(item => {
        const data = itemSchemas[kind].safeParse(item);
        if (!data.success) {
          ctx.warn('beamer_webhook_item_skipped');
          return [];
        }
        const eventId =
          'id' in data.data
            ? `post:${data.data.id}`
            : `${kind}:${seenEntryKey(JSON.stringify(data.data))}`;
        return [
          {
            payload: { kind, eventId, data: data.data as Record<string, unknown> },
            matchers: [{ connection: saved.data.connection }],
            idempotencyKey: eventId
          }
        ];
      });
      return { events, response: { status: 200, body: '' } };
    }
  })
  .routingMatchers(async ({ auth }) => [{ connection: seenEntryKey(auth.token.trim()) }])
  .build();

const personOutput = {
  userId: z.string().nullish(),
  userEmail: text,
  userFirstName: text,
  userLastName: text,
  userCustomAttributes: z.record(z.string(), z.unknown()).nullish()
};
const mapPerson = (data: z.infer<typeof itemSchemas.comment | typeof itemSchemas.nps>) => ({
  userId: data.userId == null ? data.userId : String(data.userId),
  userEmail: data.userEmail,
  userFirstName: data.userFirstName,
  userLastName: data.userLastName,
  userCustomAttributes: data.userCustomAttributes
});
const matchesKind = (kind: keyof typeof itemSchemas) => (value: unknown) => {
  const event = eventSchema.safeParse(value);
  return event.success && event.data.kind === kind;
};

export const postPublished = SlateTrigger.create(spec, {
  key: 'post_published',
  name: 'Post Published',
  description: 'A post was published in Beamer.'
})
  .triggerGroup(beamerEvents)
  .input(eventSchema)
  .output(
    z.object({
      postId: z.string(),
      title: z.string(),
      date: text,
      category: text,
      content: text,
      language: text,
      postUrl: text,
      linkUrl: text
    })
  )
  .eventAttributes(['postId', 'category'])
  .matches(matchesKind('post'))
  .map(async ({ input }) => {
    const { id, ...post } = itemSchemas.post.parse(input.data);
    return {
      type: 'post.published',
      id: input.eventId,
      output: { postId: String(id), ...post }
    };
  })
  .build();

export const commentAdded = SlateTrigger.create(spec, {
  key: 'comment_added',
  name: 'New Comment',
  description: 'A user commented in Beamer.'
})
  .triggerGroup(beamerEvents)
  .input(eventSchema)
  .output(
    z.object({
      date: z.string(),
      text: z.string(),
      postTitle: text,
      url: text,
      ...personOutput
    })
  )
  .matches(matchesKind('comment'))
  .map(async ({ input }) => {
    const data = itemSchemas.comment.parse(input.data);
    return {
      type: 'comment.added',
      id: input.eventId,
      output: {
        date: data.date,
        text: data.text,
        postTitle: data.postTitle,
        url: data.url,
        ...mapPerson(data)
      }
    };
  })
  .build();

export const npsResponseSubmitted = SlateTrigger.create(spec, {
  key: 'nps_response_submitted',
  name: 'New NPS Response',
  description: 'A user submitted an NPS score.'
})
  .triggerGroup(beamerEvents)
  .input(eventSchema)
  .output(
    z.object({
      date: z.string(),
      score: z.number(),
      feedback: text,
      url: text,
      refUrl: text,
      ...personOutput
    })
  )
  .eventAttributes(['score'])
  .matches(matchesKind('nps'))
  .map(async ({ input }) => {
    const data = itemSchemas.nps.parse(input.data);
    return {
      type: 'nps_response.submitted',
      id: input.eventId,
      output: {
        date: data.date,
        score: data.score,
        feedback: data.feedback,
        url: data.url,
        refUrl: data.refUrl,
        ...mapPerson(data)
      }
    };
  })
  .build();
