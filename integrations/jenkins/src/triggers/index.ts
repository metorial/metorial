import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { createJenkinsClient, normalizeBaseUrl } from '../lib/client';
import { spec } from '../spec';

const selectionSchema = z.object({
  jobFullName: z
    .string()
    .trim()
    .min(1)
    .describe('Full Jenkins job name, including any folders.')
});
const completedBuildSchema = z.object({
  jobFullName: selectionSchema.shape.jobFullName,
  buildNumber: z.number().int().positive(),
  result: z.string().min(1),
  url: z.string(),
  scheduledAt: z.iso.datetime(),
  estimatedCompletedAt: z.iso.datetime(),
  durationMs: z.number().int().nonnegative()
});
const buildsSchema = z.object({
  builds: z
    .array(
      z.object({
        number: completedBuildSchema.shape.buildNumber,
        result: completedBuildSchema.shape.result.nullish(),
        url: completedBuildSchema.shape.url,
        timestamp: z.number().int().nonnegative().max(8.64e15),
        duration: completedBuildSchema.shape.durationMs,
        building: z.boolean()
      })
    )
    .max(20)
});
const lookbackMs = 2 * 60 * 60_000;
const stateSchema = z.object({
  controller: z.string(),
  jobFullName: selectionSchema.shape.jobFullName,
  running: z.array(z.string()).max(20),
  highestObserved: z.number().int().nonnegative().optional()
});
const buildKey = (controller: string, job: string, number: number, timestamp: number) =>
  JSON.stringify([controller, job, number, timestamp]);

export const buildEvents = triggerGroup(spec, {
  key: 'build_events',
  name: 'Jenkins Build Events',
  description: 'Watch completed builds for one Jenkins job.',
  selectionSchema,
  eventSchema: completedBuildSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { jobFullName } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select the full name of a Jenkins job.'
      );
      const client = createJenkinsClient(ctx);
      const response = await client.getJob(jobFullName);
      if (response.fullName !== jobFullName)
        throw createApiServiceError('Jenkins returned a different job than the one selected.');
      const { builds } = parseWithServiceError(
        buildsSchema,
        response,
        'Jenkins did not return build history for the selected job.'
      );
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid saved Jenkins build history.'
            );
      const previous =
        state?.controller === client.baseUrl && state.jobFullName === jobFullName
          ? state
          : null;
      const previouslyRunning = new Set(previous?.running);
      const running: string[] = [];
      const now = Date.now();
      let highestObserved = previous?.highestObserved ?? 0;
      const events = builds.flatMap(build => {
        highestObserved = Math.max(highestObserved, build.number);
        const key = buildKey(client.baseUrl, jobFullName, build.number, build.timestamp);
        if (build.building) {
          running.push(key);
          return [];
        }
        const completedAt = build.timestamp + build.duration;
        // Jenkins timestamps the build when it was scheduled; a long queue wait
        // makes that time plus execution duration an underestimate.
        const nowObserved =
          previous?.highestObserved === undefined
            ? previous != null && completedAt >= now - lookbackMs
            : build.number > previous.highestObserved;
        if (!build.result || (!previouslyRunning.has(key) && !nowObserved)) return [];
        return [
          {
            idempotencyKey: key,
            payload: {
              jobFullName,
              buildNumber: build.number,
              result: build.result,
              url: build.url,
              scheduledAt: new Date(build.timestamp).toISOString(),
              estimatedCompletedAt: new Date(completedAt).toISOString(),
              durationMs: build.duration
            }
          }
        ];
      });
      if (builds.length >= 20)
        ctx.warn({
          reason: 'jenkins_build_history_limit',
          message: 'Only the 20 most recent builds of the selected job were checked.'
        });
      return {
        events,
        updatedState: { controller: client.baseUrl, jobFullName, running, highestObserved }
      };
    }
  })
  .routingMatchers(async ctx => [
    {
      controller: normalizeBaseUrl(ctx.auth.baseUrl),
      username: ctx.auth.username
    }
  ])
  .build();

export const buildCompleted = SlateTrigger.create(spec, {
  key: 'build_completed',
  name: 'Build Completed',
  description: 'Fires when a Jenkins build is observed with a final result.'
})
  .triggerGroup(buildEvents)
  .input(completedBuildSchema)
  .output(completedBuildSchema)
  .eventAttributes(['jobFullName', 'buildNumber', 'result'])
  .matches(payload => completedBuildSchema.safeParse(payload).success)
  .map(async ctx => ({
    type: 'build.completed',
    id: buildKey(
      normalizeBaseUrl(ctx.auth.baseUrl),
      ctx.input.jobFullName,
      ctx.input.buildNumber,
      Date.parse(ctx.input.scheduledAt)
    ),
    output: ctx.input
  }))
  .build();
