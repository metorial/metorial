import { ServiceError } from '@lowerdeck/error';
import {
  assertNewPageToken,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import type { DynamoDBClient } from '../lib/client';
import { dynamoDbServiceError } from '../lib/errors';
import { createClient } from '../lib/helpers';
import { spec } from '../spec';

const streamArn = z
  .string()
  .regex(/^arn:[\w-]+:dynamodb:[\w-]+:\d{12}:table\/[\w.-]{3,255}\/stream\/[\dT:.Z-]+$/);
const selectionSchema = z.object({
  streamArn: streamArn.describe('ARN of the enabled DynamoDB stream returned by List Streams.')
});
const shardId = z.string().regex(/^[A-Za-z0-9-]{28,65}$/);
const sequence = z.string().regex(/^\d{21,40}$/);
const iterator = z.string().min(1).max(2048);
const item = z.record(z.string(), z.record(z.string(), z.unknown()));
const changes = ['INSERT', 'MODIFY', 'REMOVE'] as const;
const views = ['KEYS_ONLY', 'NEW_IMAGE', 'OLD_IMAGE', 'NEW_AND_OLD_IMAGES'] as const;
const shard = z.object({ ShardId: shardId, ParentShardId: shardId.optional() });
const description = z.object({
  StreamDescription: z.object({
    StreamArn: streamArn,
    TableName: z.string(),
    Shards: z.array(shard).max(100).optional(),
    LastEvaluatedShardId: shardId.optional()
  })
});
const recordPage = z.object({
  NextShardIterator: iterator.nullish(),
  Records: z
    .array(
      z.object({
        awsRegion: z.string(),
        eventSource: z.literal('aws:dynamodb'),
        eventID: z.string().min(1),
        eventName: z.enum(changes),
        dynamodb: z.object({
          SequenceNumber: sequence,
          ApproximateCreationDateTime: z.number().positive().max(8.64e12).optional(),
          Keys: item,
          NewImage: item.optional(),
          OldImage: item.optional(),
          StreamViewType: z.enum(views).optional()
        })
      })
    )
    .max(250)
});
const initialEmptyPageBudget = 4;
const maxEmptyPageBudget = 24;
const maxReadRequests = 48;
const dataPageBudget = 12;
const checkpointSchema = z.object({
  sequence: sequence.optional(),
  drained: z.boolean().optional(),
  emptyPageBudget: z
    .number()
    .int()
    .min(initialEmptyPageBudget)
    .max(maxEmptyPageBudget)
    .optional()
});
const maxShards = 64;
const stateSchema = z.object({
  streamArn,
  after: shardId.optional(),
  activatedAt: z.number().int().nonnegative().optional(),
  shards: z
    .record(shardId, checkpointSchema)
    .refine(values => Object.keys(values).length <= maxShards)
});
const outputSchema = z.object({
  streamArn,
  tableName: z.string(),
  region: z.string(),
  eventId: z.string().min(1),
  change: z.enum(changes),
  sequenceNumber: sequence,
  occurredAt: z.string().optional(),
  viewType: z.enum(views).optional(),
  keys: item,
  newImage: item.optional(),
  oldImage: item.optional()
});

const describeShards = async (client: DynamoDBClient, arn: string, tableName: string) => {
  const shards = new Map<string, z.infer<typeof shard>>();
  const seen = new Set<string>();
  let next: string | undefined;
  for (let page = 0; page < 8; page++) {
    const { StreamDescription: result } = parseWithServiceError(
      description,
      await client.describeStream({ streamArn: arn, limit: 100, exclusiveStartShardId: next }),
      'DynamoDB returned an invalid stream description.'
    );
    if (result.StreamArn !== arn || result.TableName !== tableName) {
      throw dynamoDbServiceError('DynamoDB returned a different stream or table.');
    }
    for (const entry of result.Shards ?? []) shards.set(entry.ShardId, entry);
    if (shards.size > maxShards)
      throw dynamoDbServiceError('The selected stream exceeds the 64-shard polling limit.');
    next = result.LastEvaluatedShardId;
    if (!next) return shards;
    assertNewPageToken(seen, next, () =>
      dynamoDbServiceError('DynamoDB repeated a shard page token.')
    );
  }
  throw dynamoDbServiceError('DynamoDB shard discovery exceeded eight pages.');
};

const readIterator = async (
  client: DynamoDBClient,
  arn: string,
  id: string,
  checkpoint?: string
) =>
  parseWithServiceError(
    z.object({ ShardIterator: iterator }),
    await client.getShardIterator({
      streamArn: arn,
      shardId: id,
      shardIteratorType: checkpoint ? 'AFTER_SEQUENCE_NUMBER' : 'TRIM_HORIZON',
      sequenceNumber: checkpoint
    }),
    'DynamoDB returned an invalid shard iterator.'
  ).ShardIterator;

const eventKey = (arn: string, id: string) =>
  `dynamodb:${seenEntryKey(JSON.stringify([arn, id]))}`;

const isStreamError = (error: unknown, code: string) =>
  error instanceof ServiceError && error.data.upstreamCode === code;

export const streamItems = triggerGroup(spec, {
  key: 'stream_items',
  name: 'Stream Item Changes',
  selectionSchema,
  eventSchema: outputSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { streamArn: arn } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a DynamoDB stream ARN.'
      );
      const region = arn.split(':')[3];
      const tableName = arn.split('/')[1];
      if (!region || !tableName)
        throw dynamoDbServiceError('The selected stream ARN has no region or table name.');
      if (region !== ctx.config.region)
        throw dynamoDbServiceError('The selected stream is not in the connected AWS region.');
      const state =
        ctx.input.state === null
          ? {
              streamArn: arn,
              shards: {},
              after: undefined,
              activatedAt: Math.floor(Date.now() / 1000)
            }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid DynamoDB stream checkpoint.'
            );
      if (state.streamArn !== arn)
        throw dynamoDbServiceError('The saved checkpoint belongs to a different stream.');
      const client = createClient(ctx.config, ctx.auth);
      // AWS timestamps are approximate, so allow a minute around activation.
      const isAfterActivation = (record: z.infer<typeof recordPage>['Records'][number]) => {
        const created = record.dynamodb.ApproximateCreationDateTime;
        return (
          state.activatedAt === undefined ||
          created === undefined ||
          created >= state.activatedAt - 60
        );
      };
      const topology = await describeShards(client, arn, tableName);
      const checkpoints: Record<string, z.infer<typeof checkpointSchema>> = Object.fromEntries(
        Object.entries(state.shards).filter(([id]) => topology.has(id))
      );
      const eligible = [...topology.keys()]
        .filter(id => {
          const parent = topology.get(id)?.ParentShardId;
          return (
            !checkpoints[id]?.drained &&
            (!parent || !topology.has(parent) || checkpoints[parent]?.drained)
          );
        })
        .sort();
      const after = state.after ?? '';
      const ordered = [
        ...eligible.filter(id => id > after),
        ...eligible.filter(id => id <= after)
      ];
      const events = new Map<
        string,
        { payload: z.infer<typeof outputSchema>; idempotencyKey: string }
      >();
      let bytes = 0;
      let lastVisited = state.after;
      let readRequests = 0;
      let emptyBudgetExceeded = false;
      const start = async (id: string, last?: string) => {
        try {
          return { next: await readIterator(client, arn, id, last), last };
        } catch (error) {
          if (!last || !isStreamError(error, 'TrimmedDataAccessException')) throw error;
          ctx.warn({
            reason: 'dynamodb_stream_checkpoint_trimmed',
            message: 'The saved sequence expired. Reading the remaining retained records.'
          });
          return { next: await readIterator(client, arn, id), last: undefined };
        }
      };

      for (const id of ordered.slice(0, 8)) {
        if (readRequests >= maxReadRequests) break;
        const checkpoint = checkpoints[id];
        const emptyBudget = checkpoint?.emptyPageBudget ?? initialEmptyPageBudget;
        let { next, last }: { next: string | null | undefined; last: string | undefined } =
          await start(id, checkpoint?.sequence);
        let drained = false;
        let limited = false;
        let recovered = false;
        let emptyPages = 0;
        let dataPages = 0;
        while (
          next &&
          dataPages < dataPageBudget &&
          emptyPages < emptyBudget &&
          readRequests < maxReadRequests
        ) {
          readRequests++;
          let response: z.infer<typeof recordPage>;
          try {
            response = parseWithServiceError(
              recordPage,
              await client.getRecords({ shardIterator: next, limit: 250 }),
              'DynamoDB returned an invalid stream records page.'
            );
          } catch (error) {
            if (
              recovered ||
              (!isStreamError(error, 'ExpiredIteratorException') &&
                !isStreamError(error, 'TrimmedDataAccessException'))
            )
              throw error;
            // Retry from the last accepted record, never from the latest position.
            recovered = true;
            ({ next, last } = await start(id, last));
            continue;
          }
          // Pages of pre-activation history must not use up the delivery budget.
          if (response.Records.length === 0) emptyPages++;
          else if (response.Records.some(isAfterActivation)) dataPages++;
          for (const record of response.Records) {
            if (record.awsRegion !== region)
              throw dynamoDbServiceError(
                'DynamoDB returned a record from a different region.'
              );
            const row = record.dynamodb;
            if (!isAfterActivation(record)) {
              last = row.SequenceNumber;
              continue;
            }
            const payload = {
              streamArn: arn,
              tableName,
              region,
              eventId: record.eventID,
              change: record.eventName,
              sequenceNumber: row.SequenceNumber,
              occurredAt:
                row.ApproximateCreationDateTime === undefined
                  ? undefined
                  : new Date(row.ApproximateCreationDateTime * 1000).toISOString(),
              viewType: row.StreamViewType,
              keys: row.Keys,
              newImage: row.NewImage,
              oldImage: row.OldImage
            };
            const idempotencyKey = eventKey(arn, record.eventID);
            if (!events.has(idempotencyKey)) {
              const size = Buffer.byteLength(JSON.stringify(payload));
              if (size > 1_500_000)
                throw dynamoDbServiceError(
                  'A DynamoDB stream record exceeds the polling response limit.'
                );
              if (bytes + size > 1_500_000) {
                limited = true;
                break;
              }
              bytes += size;
              events.set(idempotencyKey, { payload, idempotencyKey });
            }
            last = row.SequenceNumber;
          }
          if (limited) break;
          next = response.NextShardIterator;
          drained = !next;
        }
        // The iterator expires at the normal poll interval. If we could not find a
        // record, replay from the same boundary with a larger (but bounded) read budget.
        const hitEmptyBudget = !drained && !limited && emptyPages === emptyBudget;
        const nextEmptyBudget =
          drained || dataPages > 0
            ? initialEmptyPageBudget
            : hitEmptyBudget
              ? Math.min(emptyBudget * 2, maxEmptyPageBudget)
              : emptyBudget;
        emptyBudgetExceeded ||=
          hitEmptyBudget && emptyBudget === maxEmptyPageBudget && dataPages === 0;
        checkpoints[id] = {
          sequence: last,
          drained,
          emptyPageBudget:
            nextEmptyBudget > initialEmptyPageBudget ? nextEmptyBudget : undefined
        };
        // A shard whose next record did not fit is read first in the next poll.
        if (!limited || last !== checkpoint?.sequence) lastVisited = id;
        if (limited) break;
      }

      if (emptyBudgetExceeded)
        ctx.warn({
          reason: 'dynamodb_stream_empty_page_limit',
          message:
            'A shard did not return a record within 24 empty pages. The saved position was not advanced.'
        });

      return {
        events: [...events.values()],
        updatedState: {
          streamArn: arn,
          after: lastVisited,
          activatedAt: state.activatedAt,
          shards: checkpoints
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { region: ctx.config.region, credentialId: seenEntryKey(ctx.auth.accessKeyId) }
  ])
  .build();

const itemTrigger = (
  change: (typeof changes)[number],
  key: string,
  name: string,
  type: string
) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(streamItems)
    .input(outputSchema)
    .output(outputSchema)
    .eventAttributes(['streamArn', 'tableName', 'change'])
    .matches(payload => {
      const parsed = outputSchema.safeParse(payload);
      return parsed.success && parsed.data.change === change;
    })
    .map(async ctx => ({
      type,
      id: eventKey(ctx.input.streamArn, ctx.input.eventId),
      output: ctx.input
    }))
    .build();

export const itemInserted = itemTrigger(
  'INSERT',
  'item_inserted',
  'Item Inserted',
  'item.inserted'
);
export const itemModified = itemTrigger(
  'MODIFY',
  'item_modified',
  'Item Modified',
  'item.modified'
);
export const itemRemoved = itemTrigger(
  'REMOVE',
  'item_removed',
  'Item Removed',
  'item.removed'
);
