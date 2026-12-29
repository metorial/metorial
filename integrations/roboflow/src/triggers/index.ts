import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { RoboflowClient } from '../lib/client';
import { spec } from '../spec';

const bound = 1000;
const slug = z.string().regex(/^[A-Za-z0-9_-]{1,256}$/);
const projectId = z.string().regex(/^[A-Za-z0-9_-]{1,256}(\/[A-Za-z0-9_-]{1,256})?$/);
const id = z.string().min(1).max(512);
const version = z.number().int().positive();
const ts = z.iso.datetime({ offset: true });
const ms = z.number().nonnegative().max(8.64e15);
const projectSelection = z.object({
  projectId: projectId.describe('Project slug or full project ID from List Projects.')
});
const trainingSelection = projectSelection.extend({
  version: version.describe('Dataset version number from Get Project.')
});
const projectScope = z.object({ workspaceId: slug, projectId });
const checkpoint = z.object({
  scope: z.string(),
  seen: z.array(z.string()).max(bound * 4)
});
const digest = (data: unknown) =>
  createHash('sha256').update(JSON.stringify(data)).digest('hex');
const iso = (value: number | null | undefined) =>
  value == null ? null : new Date(value).toISOString();
const reject = (message: string) =>
  createApiServiceError(message, { reason: 'roboflow_watch_error' });

function readState(state: unknown, scope: string) {
  if (state == null) return null;
  const saved = parseWithServiceError(
    checkpoint,
    state,
    'The saved Roboflow checkpoint is invalid.'
  );
  if (saved.scope !== scope)
    throw reject('The selected Roboflow resource has changed. Create a new watch.');
  return saved;
}

type Observation<T> = { resource: string; payload: T };

function observations<T extends { eventId: string }>(
  scope: string,
  state: z.infer<typeof checkpoint> | null,
  present: string[],
  candidates: Observation<T>[]
) {
  const inListing = new Set(present);
  const seen = new Set((state?.seen ?? []).filter(entry => inListing.has(entry.slice(0, 64))));
  const events: { idempotencyKey: string; payload: T }[] = [];
  for (const { resource, payload } of candidates) {
    const key = `${resource}:${payload.eventId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (state) events.push({ idempotencyKey: payload.eventId, payload });
  }
  return { events, updatedState: { scope, seen: [...seen] } };
}

type Credentials = {
  token: string;
  workspaceId?: string;
  refreshToken?: string;
  expiresAt?: string;
};
const workspace = async (client: RoboflowClient) =>
  parseWithServiceError(
    slug,
    await client.getWorkspaceId(),
    'Roboflow did not return the connected workspace.'
  );
const routingMatchers = async ({ auth }: { auth: Credentials }) => [
  { workspaceId: await workspace(new RoboflowClient(auth)) }
];
async function selectedProject(
  client: RoboflowClient,
  selected: z.infer<typeof projectSelection>
) {
  const workspaceId = await workspace(client);
  const full = selected.projectId.includes('/')
    ? selected.projectId
    : `${workspaceId}/${selected.projectId}`;
  if (!full.startsWith(`${workspaceId}/`))
    throw reject('Select a project in the connected Roboflow workspace.');
  return { workspaceId, projectId: full };
}

const versionRow = z.object({
  id,
  name: z.string().nullish(),
  created: z.number().nonnegative().max(8.64e12).nullish(),
  images: z.number().int().nonnegative().nullish(),
  generating: z.boolean().optional()
});
const datasetOutput = projectScope.extend({
  version,
  versionId: id,
  name: z.string().nullable(),
  createdAt: ts.nullable(),
  images: z.number().int().nonnegative().nullable()
});
const datasetEvent = datasetOutput.extend({ eventId: id });
export const datasetVersions = triggerGroup(spec, {
  key: 'dataset_versions',
  name: 'Roboflow Dataset Versions',
  description: 'Watch completed dataset version generation in a selected project.',
  selectionSchema: projectSelection,
  eventSchema: datasetEvent
})
  .routingMatchers(routingMatchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const client = new RoboflowClient(auth);
      const selected = parseWithServiceError(
        projectSelection,
        input.selection,
        'Select a Roboflow project.'
      );
      const ids = await selectedProject(client, selected);
      const scope = digest([ids.projectId]);
      const saved = readState(input.state, scope);
      const data = parseWithServiceError(
        z.object({
          project: z.object({ id: projectId }),
          versions: z.array(versionRow).max(bound).optional()
        }),
        await client.getProject(ids.workspaceId, ids.projectId, { fresh: true }),
        'Roboflow returned invalid project versions or exceeded the 1,000-row watch limit.'
      );
      if (data.project.id !== ids.projectId)
        throw reject('Roboflow returned a different project.');
      const present: string[] = [];
      const candidates: Observation<z.infer<typeof datasetEvent>>[] = [];
      for (const row of data.versions ?? []) {
        const number = Number(row.id.split('/').at(-1));
        if (
          !row.id.startsWith(`${ids.projectId}/`) ||
          row.id !== `${ids.projectId}/${number}` ||
          !version.safeParse(number).success
        )
          throw reject(
            'Roboflow returned a dataset version for a different project or with an invalid ID.'
          );
        const resource = digest(row.id);
        present.push(resource);
        if (row.generating !== false) continue;
        candidates.push({
          resource,
          payload: {
            ...ids,
            version: number,
            versionId: row.id,
            name: row.name ?? null,
            createdAt: row.created == null ? null : iso(row.created * 1000),
            images: row.images ?? null,
            eventId: `roboflow:version:${resource}`
          }
        });
      }
      return observations(scope, saved, present, candidates);
    }
  })
  .build();

export const datasetVersionReady = SlateTrigger.create(spec, {
  key: 'dataset_version_ready',
  name: 'Dataset Version Ready'
})
  .triggerGroup(datasetVersions)
  .input(datasetEvent)
  .output(datasetOutput)
  .eventAttributes(['workspaceId', 'projectId', 'versionId'])
  .matches(payload => datasetEvent.safeParse(payload).success)
  .map(async ({ input: { eventId, ...output } }) => ({
    id: eventId,
    type: 'dataset.version.ready',
    output
  }))
  .build();

const trainingStatus = z.enum(['finished', 'failed', 'cancelled', 'stopped']);
const trainingOutput = projectScope.extend({
  version,
  trainingId: id,
  status: trainingStatus,
  modelType: z.string().nullable(),
  modelIds: z.array(id),
  startedAt: ts.nullable(),
  endedAt: ts.nullable()
});
const trainingEvent = trainingOutput.extend({ eventId: id });
const trainingRow = z.object({
  // Null when the version has no training (status `not_started`).
  id: id.nullable(),
  versionId: z.string().nullish(),
  status: z.string(),
  start: ms.nullish(),
  end: ms.nullish(),
  jobType: z.string().nullish(),
  modelType: z.string().nullish(),
  modelIds: z.array(id).max(bound).nullish()
});
export const trainings = triggerGroup(spec, {
  key: 'trainings',
  name: 'Roboflow Training Runs',
  description: 'Watch training outcomes on a selected dataset version.',
  selectionSchema: trainingSelection,
  eventSchema: trainingEvent
})
  .routingMatchers(routingMatchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const selected = parseWithServiceError(
        trainingSelection,
        input.selection,
        'Select a Roboflow project and dataset version.'
      );
      const client = new RoboflowClient(auth);
      const ids = await selectedProject(client, selected);
      const scope = digest([ids.projectId, selected.version]);
      const saved = readState(input.state, scope);
      const data = parseWithServiceError(
        z.object({ trainings: z.array(trainingRow).max(bound).optional() }),
        await client.listTrainings(ids.workspaceId, ids.projectId, selected.version),
        'Roboflow returned invalid training runs or exceeded the 1,000-row watch limit.'
      );
      const present: string[] = [];
      const candidates: Observation<z.infer<typeof trainingEvent>>[] = [];
      for (const row of data.trainings ?? []) {
        if (row.versionId != null && row.versionId !== String(selected.version))
          throw reject('Roboflow returned a training run from a different dataset version.');
        if (row.id === null) continue;
        const resource = digest(row.id);
        present.push(resource);
        const status = trainingStatus.safeParse(row.status);
        if (!status.success || row.jobType === 'external-upload') continue;
        candidates.push({
          resource,
          payload: {
            ...ids,
            version: selected.version,
            trainingId: row.id,
            status: status.data,
            modelType: row.modelType ?? null,
            modelIds: row.modelIds ?? [],
            startedAt: iso(row.start),
            endedAt: iso(row.end),
            eventId: `roboflow:training:${digest([scope, row.id, status.data])}`
          }
        });
      }
      return observations(scope, saved, present, candidates);
    }
  })
  .build();

const training = (status: z.infer<typeof trainingStatus>, name: string) =>
  SlateTrigger.create(spec, { key: `training_${status}`, name })
    .triggerGroup(trainings)
    .input(trainingEvent)
    .output(trainingOutput)
    .eventAttributes(['workspaceId', 'projectId', 'trainingId', 'status'])
    .matches(payload => {
      const event = trainingEvent.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input: { eventId, ...output } }) => ({
      id: eventId,
      type: `training.${status}`,
      output
    }))
    .build();

export const trainingFinished = training('finished', 'Training Finished');
export const trainingFailed = training('failed', 'Training Failed');
export const trainingCancelled = training('cancelled', 'Training Cancelled');
export const trainingStopped = training('stopped', 'Training Stopped');

const annotationStatus = z.enum(['review', 'complete']);
const annotationOutput = projectScope.extend({
  jobId: id,
  name: z.string().nullable(),
  status: annotationStatus,
  sourceBatch: id.nullable()
});
const annotationEvent = annotationOutput.extend({ eventId: id });
const annotationRow = z.object({
  id,
  status: z.string(),
  name: z.string().nullish(),
  sourceBatch: id.nullish()
});
export const annotationJobs = triggerGroup(spec, {
  key: 'annotation_jobs',
  name: 'Roboflow Annotation Jobs',
  description: 'Watch jobs entering review or completing in a selected project.',
  selectionSchema: projectSelection,
  eventSchema: annotationEvent
})
  .routingMatchers(routingMatchers)
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const selected = parseWithServiceError(
        projectSelection,
        input.selection,
        'Select a Roboflow project.'
      );
      const client = new RoboflowClient(auth);
      const ids = await selectedProject(client, selected);
      const scope = digest([ids.projectId]);
      const saved = readState(input.state, scope);
      const { jobs } = parseWithServiceError(
        z.object({ jobs: z.array(annotationRow).max(bound).optional() }),
        await client.listJobs(ids.workspaceId, ids.projectId),
        'Roboflow returned invalid annotation jobs or exceeded the 1,000-row watch limit.'
      );
      const present: string[] = [];
      const candidates: Observation<z.infer<typeof annotationEvent>>[] = [];
      for (const row of jobs ?? []) {
        const resource = digest(row.id);
        present.push(resource);
        const status = annotationStatus.safeParse(row.status);
        if (!status.success) continue;
        candidates.push({
          resource,
          payload: {
            ...ids,
            jobId: row.id,
            status: status.data,
            name: row.name ?? null,
            sourceBatch: row.sourceBatch ?? null,
            eventId: `roboflow:annotation:${digest([scope, row.id, status.data])}`
          }
        });
      }
      return observations(scope, saved, present, candidates);
    }
  })
  .build();

const annotation = (
  status: z.infer<typeof annotationStatus>,
  key: string,
  name: string,
  type: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(annotationJobs)
    .input(annotationEvent)
    .output(annotationOutput)
    .eventAttributes(['workspaceId', 'projectId', 'jobId', 'status'])
    .matches(payload => {
      const event = annotationEvent.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input: { eventId, ...output } }) => ({ id: eventId, type, output }))
    .build();

export const annotationJobInReview = annotation(
  'review',
  'annotation_job_in_review',
  'Annotation Job In Review',
  'annotation.job.in_review'
);
export const annotationJobCompleted = annotation(
  'complete',
  'annotation_job_completed',
  'Annotation Job Completed',
  'annotation.job.completed'
);
