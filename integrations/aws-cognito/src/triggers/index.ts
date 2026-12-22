import {
  assertNewPageToken,
  parseWithServiceError,
  SlateTrigger,
  seenEntryKey,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { cognitoServiceError } from '../lib/errors';
import { createCognitoClient } from '../lib/helpers';
import { spec } from '../spec';

const poolId = z
  .string()
  .regex(/^[\w-]+_[A-Za-z0-9]+$/)
  .max(55);
const poolArn = z.string().regex(/^arn:[\w-]+:cognito-idp:[\w-]+:\d{12}:userpool\/[\w-]+$/);
const selectionSchema = z.object({
  userPoolId: poolId.describe('ID of the Cognito user pool returned by List User Pools.')
});
const seconds = z.number().positive().max(8.64e12);
const token = z.string().min(1).max(8192);
const pageBudget = 4;
const overlapSeconds = 3600;

const poolResponse = z.object({ UserPool: z.object({ Id: poolId, Arn: poolArn }) });
const userPage = z.object({
  Users: z
    .array(
      z.object({
        Username: z.string().min(1),
        UserCreateDate: seconds,
        Attributes: z.array(z.object({ Name: z.string(), Value: z.string() }))
      })
    )
    .max(60)
    .optional(),
  PaginationToken: token.optional()
});
const stateSchema = z.object({
  poolArn,
  activatedAt: seconds,
  lower: seconds,
  upper: seconds,
  continuation: z.object({ token, savedAt: seconds }).optional(),
  recentTokens: z.array(z.string()).max(16)
});
const outputSchema = z.object({
  userPoolId: poolId,
  userPoolArn: poolArn,
  userId: z.string().min(1),
  username: z.string().min(1),
  createdAt: z.string()
});
const eventSchema = outputSchema.extend({ eventId: z.string() });

export const userPoolUsers = triggerGroup(spec, {
  key: 'user_pool_users',
  name: 'User Pool Users',
  selectionSchema,
  eventSchema
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { userPoolId } = parseWithServiceError(
        selectionSchema,
        ctx.input.selection,
        'Select a Cognito user pool.'
      );
      if (!userPoolId.startsWith(`${ctx.config.region}_`)) {
        throw cognitoServiceError(
          'The selected user pool is not in the connected AWS region.'
        );
      }
      const client = createCognitoClient(ctx);
      const { UserPool: pool } = parseWithServiceError(
        poolResponse,
        await client.describeUserPool(userPoolId),
        'Amazon Cognito did not return the selected user pool identity.'
      );
      if (
        pool.Id !== userPoolId ||
        !pool.Arn.endsWith(`:userpool/${userPoolId}`) ||
        pool.Arn.split(':')[3] !== ctx.config.region
      ) {
        throw cognitoServiceError('Amazon Cognito returned a different user pool.');
      }

      const now = Date.now() / 1000;
      const state: z.infer<typeof stateSchema> =
        ctx.input.state === null
          ? { poolArn: pool.Arn, activatedAt: now, lower: now, upper: now, recentTokens: [] }
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'Invalid Cognito user scan checkpoint.'
            );
      if (
        state.poolArn !== pool.Arn ||
        state.lower < state.activatedAt ||
        state.upper < state.lower
      ) {
        throw cognitoServiceError(
          'The Cognito user scan checkpoint does not match the selected pool or time window.'
        );
      }
      const upper = state.continuation ? state.upper : Math.max(now, state.upper);
      // Cognito expires pagination tokens after an hour. Restart the same window,
      // without advancing its lower bound or treating independently sorted pages as interchangeable.
      const resume = state.continuation && now - state.continuation.savedAt < 55 * 60;
      const seenTokens = new Set(resume ? state.recentTokens : []);
      let next = resume ? state.continuation?.token : undefined;
      const events = new Map<
        string,
        { payload: z.infer<typeof eventSchema>; idempotencyKey: string }
      >();

      for (let page = 0; page < pageBudget; page++) {
        const response: z.infer<typeof userPage> = parseWithServiceError(
          userPage,
          await client.listUsers(userPoolId, { limit: 60, paginationToken: next }),
          'Amazon Cognito returned an invalid user list.'
        );
        for (const user of response.Users ?? []) {
          if (user.UserCreateDate < state.lower || user.UserCreateDate > upper) continue;
          const userId = user.Attributes.find(attribute => attribute.Name === 'sub')?.Value;
          if (!userId)
            throw cognitoServiceError(
              'A Cognito user record is missing its stable sub identifier.'
            );
          const eventId = `cognito:${seenEntryKey(JSON.stringify([pool.Arn, userId]))}`;
          events.set(eventId, {
            idempotencyKey: eventId,
            payload: {
              eventId,
              userId,
              userPoolId,
              userPoolArn: pool.Arn,
              username: user.Username,
              createdAt: new Date(user.UserCreateDate * 1000).toISOString()
            }
          });
        }
        next = response.PaginationToken;
        if (!next) {
          return {
            events: [...events.values()],
            updatedState: {
              ...state,
              lower: Math.max(state.activatedAt, upper - overlapSeconds),
              upper,
              continuation: undefined,
              recentTokens: []
            }
          };
        }
        assertNewPageToken(seenTokens, seenEntryKey(next), () =>
          cognitoServiceError('Amazon Cognito repeated a user pagination token.')
        );
      }
      return {
        events: [...events.values()],
        updatedState: {
          ...state,
          upper,
          continuation: next ? { token: next, savedAt: now } : undefined,
          recentTokens: [...seenTokens].slice(-16)
        }
      };
    }
  })
  .routingMatchers(async ctx => [
    { region: ctx.config.region, credentialId: seenEntryKey(ctx.auth.accessKeyId) }
  ])
  .build();

export const userCreated = SlateTrigger.create(spec, {
  key: 'user_created',
  name: 'User Created'
})
  .triggerGroup(userPoolUsers)
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['userPoolId', 'userId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ctx => {
    const { eventId, ...output } = ctx.input;
    return { type: 'user.created', id: eventId, output };
  })
  .build();
