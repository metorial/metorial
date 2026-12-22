import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { GoSquaredClient } from '../lib/client';
import { spec } from '../spec';

const pageSize = 250;
const maxPages = 8;
const intervalSeconds = 900;
const maxRows = pageSize * maxPages;
const millis = z.number().int().min(0).max(8.64e15);
const identifier = z.string().min(1).max(512);
const selectedId = identifier.refine(id => Boolean(id.trim()) && !['.', '..'].includes(id));
const groupSelection = z.object({
  groupId: selectedId.describe('Smart Group ID from List Smart Groups.')
});
const site = (config: { siteToken?: string }) =>
  parseWithServiceError(
    identifier,
    config.siteToken?.trim(),
    'Set a GoSquared project token in the connection settings to receive events.'
  );
const pagingError = () =>
  createApiServiceError('The GoSquared event window could not be fully paged.');

const memberPage = z.object({
  people: z.array(z.object({ id: identifier })).max(pageSize),
  total: z.number().int().nonnegative().optional()
});
const memberState = z.object({
  siteToken: identifier,
  groupId: identifier,
  startedAt: millis,
  generation: z.number().int().nonnegative(),
  memberIds: z.array(identifier).max(maxRows),
  pendingExitIds: z.array(identifier).max(maxRows).default([])
});
const memberOutput = z.object({
  siteToken: identifier,
  groupId: identifier,
  personId: identifier,
  change: z.enum(['entered', 'exited']),
  observedAt: z.iso.datetime()
});
const memberEvent = memberOutput.extend({ id: z.string() });

export const smartGroupMembership = triggerGroup(spec, {
  key: 'smart_group_membership',
  name: 'Smart Group Membership',
  eventSchema: memberEvent,
  selectionSchema: groupSelection
})
  .polling({
    intervalSeconds,
    pollEvents: async ctx => {
      const { groupId } = parseWithServiceError(
        groupSelection,
        ctx.input.selection,
        'Select a GoSquared Smart Group before polling for membership.'
      );
      const siteToken = site(ctx.config);
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              memberState,
              ctx.input.state,
              'The saved GoSquared Smart Group baseline is invalid.'
            );
      if (state && (state.siteToken !== siteToken || state.groupId !== groupId)) {
        throw createApiServiceError(
          'The GoSquared Smart Group or project does not match the baseline.'
        );
      }
      const client = new GoSquaredClient({ ...ctx.auth, siteToken });
      const members = new Set<string>();
      let total: number | undefined;
      let complete = false;
      let usedOffsets = false;
      for (let page = 0; page < maxPages; page++) {
        if (page > 0) usedOffsets = true;
        const result = parseWithServiceError(
          memberPage,
          await client.getSmartGroupPeople(groupId, {
            fields: 'id',
            sort: 'id:asc',
            limit: `${page * pageSize},${pageSize}`
          }),
          'GoSquared returned an invalid Smart Group membership page.'
        );
        if (result.total !== undefined) {
          if (total !== undefined && total !== result.total) throw pagingError();
          total = result.total;
        }
        for (const person of result.people) {
          if (members.has(person.id)) throw pagingError();
          members.add(person.id);
        }
        if (total !== undefined && members.size > total) throw pagingError();
        if (
          members.size === total ||
          (total === undefined && result.people.length < pageSize)
        ) {
          complete = true;
          break;
        }
        if (result.people.length !== pageSize || (total !== undefined && total > maxRows))
          break;
      }
      if (!complete) throw pagingError();

      const observedAt = new Date();
      const startedAt = state?.startedAt ?? observedAt.getTime();
      const generation = (state?.generation ?? 0) + 1;
      const pendingExitIds: string[] = [];
      const events: { payload: z.infer<typeof memberEvent>; idempotencyKey: string }[] = [];
      if (state) {
        const pending = new Set(state.pendingExitIds);
        const previous = new Set([...state.memberIds, ...pending]);
        const track = (personId: string, change: 'entered' | 'exited') => {
          const id = JSON.stringify([
            siteToken,
            groupId,
            personId,
            change,
            startedAt,
            generation
          ]);
          events.push({
            idempotencyKey: id,
            payload: {
              id,
              siteToken,
              groupId,
              personId,
              change,
              observedAt: observedAt.toISOString()
            }
          });
        };
        for (const personId of [...members].sort())
          if (!previous.has(personId)) track(personId, 'entered');
        for (const personId of [...previous].sort()) {
          if (members.has(personId)) continue;
          // A shifting offset can hide a member even when every page reports the same total.
          if (usedOffsets && !pending.has(personId)) pendingExitIds.push(personId);
          else track(personId, 'exited');
        }
      }
      return {
        events,
        updatedState: {
          siteToken,
          groupId,
          startedAt,
          generation,
          memberIds: [...members].sort(),
          pendingExitIds
        }
      };
    }
  })
  .routingMatchers(async ctx => [{ siteToken: site(ctx.config) }])
  .build();

export const membershipTriggers = (
  [
    ['entered', 'Person Entered Smart Group'],
    ['exited', 'Person Exited Smart Group']
  ] as const
).map(([change, name]) =>
  SlateTrigger.create(spec, { key: `smart_group_${change}`, name })
    .triggerGroup(smartGroupMembership)
    .input(memberEvent)
    .output(memberOutput)
    .eventAttributes(['siteToken', 'groupId', 'personId', 'change'])
    .matches(payload => {
      const result = memberEvent.safeParse(payload);
      return result.success && result.data.change === change;
    })
    .map(async ({ input: { id, ...output } }) => ({
      type: `smart_group.${change}`,
      id,
      output
    }))
    .build()
);
