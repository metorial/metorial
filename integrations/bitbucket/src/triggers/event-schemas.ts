import { z } from 'zod';

const guidPattern = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
export const bitbucketUuid = z
  .string()
  .regex(new RegExp(`^(?:${guidPattern}|\\{${guidPattern}\\})$`, 'i'))
  .transform(value => value.replace(/^\{|\}$/g, '').toLowerCase());
export const providerUuid = (id: string) => `{${id}}`;
export const workspaceSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9_-]*$/i)
  .max(128);
export const repositorySchema = z.object({
  uuid: bitbucketUuid,
  name: z.string().min(1),
  full_name: z.string().regex(/^[^/]+\/[^/]+$/),
  links: z.object({ html: z.object({ href: z.string() }).optional() }).optional()
});

export const eventNames = [
  'repo:push',
  'pullrequest:created',
  'pullrequest:fulfilled',
  'pullrequest:rejected'
] as const;
export const eventNameSchema = z.enum(eventNames);
export const repositoryEnvelope = z.object({ repository: repositorySchema });

const actor = z.object({
  uuid: bitbucketUuid.optional(),
  account_id: z.string().optional(),
  display_name: z.string().optional()
});
const ref = z.object({
  type: z.string(),
  name: z.string(),
  // An annotated tag and a branch both expose the new or previous target hash.
  target: z.object({ hash: z.string() }).optional()
});
const change = z.object({
  new: ref.nullable(),
  old: ref.nullable(),
  created: z.boolean(),
  closed: z.boolean(),
  forced: z.boolean(),
  truncated: z.boolean()
});
const prSide = z.object({
  branch: z.object({ name: z.string() }),
  commit: z.object({ hash: z.string() }).nullish(),
  repository: z.object({ uuid: bitbucketUuid }).nullish()
});

export const pushBodySchema = repositoryEnvelope.extend({
  actor: actor.optional(),
  push: z.object({ changes: z.array(change) })
});
export const pullRequestBodySchema = repositoryEnvelope.extend({
  actor: actor.optional(),
  pullrequest: z.object({
    id: z.number().int().positive(),
    title: z.string(),
    state: z.string(),
    source: prSide,
    destination: prSide,
    merge_commit: z.object({ hash: z.string() }).nullish(),
    created_on: z.iso.datetime({ offset: true }).optional(),
    updated_on: z.iso.datetime({ offset: true }).optional(),
    links: z.object({ html: z.object({ href: z.string() }).optional() }).optional()
  })
});

const baseOutput = z.object({
  deliveryId: bitbucketUuid,
  repositoryId: bitbucketUuid,
  repositoryName: z.string(),
  repositoryFullName: z.string(),
  repositoryUrl: z.string().optional(),
  actorId: z.string().optional()
});
export const pushOutput = baseOutput.extend({
  refNames: z.array(z.string()),
  changes: z.array(change)
});
export const pullRequestOutput = baseOutput.extend({
  pullRequestId: z.number().int().positive(),
  title: z.string(),
  state: z.string(),
  sourceBranch: z.string(),
  destinationBranch: z.string(),
  sourceRepositoryId: bitbucketUuid.optional(),
  destinationRepositoryId: bitbucketUuid.optional(),
  sourceCommit: z.string().optional(),
  destinationCommit: z.string().optional(),
  mergeCommit: z.string().optional(),
  createdAt: z.iso.datetime({ offset: true }).optional(),
  updatedAt: z.iso.datetime({ offset: true }).optional(),
  pullRequestUrl: z.string().optional()
});

const eventId = z.string().regex(/^[a-f0-9]{64}$/);
export const pushEvent = z.object({
  event: z.literal('repo:push'),
  eventId,
  output: pushOutput
});
export const pullRequestEvent = z.object({
  event: z.enum(['pullrequest:created', 'pullrequest:fulfilled', 'pullrequest:rejected']),
  eventId,
  output: pullRequestOutput
});
export const repositoryEventSchema = z.discriminatedUnion('event', [
  pushEvent,
  pullRequestEvent
]);
