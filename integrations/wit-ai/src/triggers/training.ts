import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const appId = z.string().regex(/^\d+$/);
const appPageSchema = z.array(
  z.object({ id: appId, is_app_for_token: z.boolean().optional() })
);
const timestampSchema = z.iso.datetime({ offset: true });
const appTimestamp = z
  .string()
  .transform(value => value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'))
  .pipe(timestampSchema)
  .transform(value => new Date(value).toISOString());
const appSchema = z.object({
  id: appId,
  name: z.string(),
  training_status: z.enum(['done', 'scheduled', 'ongoing']),
  last_trained_at: appTimestamp.nullish(),
  last_training_duration_secs: z.number().int().nonnegative().nullish()
});
const stateSchema = z.object({
  appId,
  apiVersion: z.string(),
  trainedAt: timestampSchema.nullable()
});
const eventSchema = z.object({
  type: z.literal('app.training_completed'),
  appId,
  name: z.string(),
  trainedAt: timestampSchema,
  durationSeconds: z.number().int().nonnegative().optional()
});
const outputSchema = eventSchema.omit({ type: true });
const eventId = (id: string, trainedAt: string) => `witai:${id}:training:${trainedAt}`;
const limit = 500;

async function findTokenApp(client: Client) {
  for (let offset = 0; offset < 10_000; offset += limit) {
    const apps = parseWithServiceError(
      appPageSchema,
      await client.listApps(limit, offset),
      'Wit.ai returned an invalid app list.'
    );
    const app = apps.find(row => row.is_app_for_token === true);
    if (app) return app.id;
    if (apps.length < limit) break;
  }
  throw createApiServiceError('Wit.ai did not identify an app for this Server Access Token.');
}

// https://wit.ai/docs/http/20240304/#get-information-for-a-specific-app
export const trainingEvents = triggerGroup(spec, {
  key: 'training_events',
  name: 'App Training Events',
  description:
    'Watch completed training for the app associated with your Server Access Token.',
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { apiVersion } = ctx.config;
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Wit.ai training checkpoint.'
            );
      if (state && state.apiVersion !== apiVersion)
        throw createApiServiceError(
          'The Wit.ai training checkpoint uses a different API version.'
        );

      const client = new Client({ token: ctx.auth.token, apiVersion });
      const id = state?.appId ?? (await findTokenApp(client));
      const app = parseWithServiceError(
        appSchema,
        await client.getApp(id),
        'Wit.ai returned invalid training status.'
      );
      if (app.id !== id) throw createApiServiceError('Wit.ai returned a different app.');
      const trainedAt = app.last_trained_at ?? null;
      if (!state) return { events: [], updatedState: { appId: id, apiVersion, trainedAt } };

      if (
        app.training_status !== 'done' ||
        !trainedAt ||
        (state.trainedAt && Date.parse(trainedAt) <= Date.parse(state.trainedAt))
      )
        return { events: [] };

      return {
        events: [
          {
            payload: {
              type: 'app.training_completed',
              appId: id,
              name: app.name,
              trainedAt,
              durationSeconds: app.last_training_duration_secs ?? undefined
            },
            idempotencyKey: eventId(id, trainedAt)
          }
        ],
        updatedState: { ...state, trainedAt }
      };
    }
  })
  .routingMatchers(async ctx => [
    { appId: await findTokenApp(new Client({ ...ctx.config, token: ctx.auth.token })) }
  ])
  .build();

export const appTrainingCompleted = SlateTrigger.create(spec, {
  key: 'app_training_completed',
  name: 'App Training Completed'
})
  .triggerGroup(trainingEvents)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['appId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({
    type,
    id: eventId(output.appId, output.trainedAt),
    output
  }))
  .build();
