import { createHash } from 'node:crypto';
import { z } from 'zod';
import { webhookIdPattern } from '../lib/client';

export const coreFamilies = [
  {
    key: 'checkin_response_events',
    name: 'Check-in Response Changed',
    events: [
      'followups.response.completed',
      'followups.response.updated',
      'followups.response.deleted'
    ]
  },
  {
    key: 'form_response_events',
    name: 'Form Response Changed',
    events: ['forms.response.created', 'forms.response.updated', 'forms.response.deleted']
  },
  { key: 'kudos_posted', name: 'Kudos Posted', events: ['kudos.posted'] },
  {
    key: 'organization_user_events',
    name: 'Organization User Activation Changed',
    events: ['organization.user_activated', 'organization.user_deactivated']
  },
  {
    key: 'team_membership_events',
    name: 'Team Membership Changed',
    events: ['organization.team_user_added', 'organization.team_user_removed']
  }
];

export const planFamilies = [
  {
    key: 'plan_task_events',
    name: 'Plan Task Changed',
    entity: 'task',
    events: [
      'tasks.task.created',
      'tasks.task.updated',
      'tasks.task.state_changed',
      'tasks.task.owner_changed',
      'tasks.task.moved',
      'tasks.task.comment_created',
      'tasks.task.archived',
      'tasks.task.participant_added',
      'tasks.task.participant_removed'
    ]
  },
  {
    key: 'plan_board_events',
    name: 'Plan Board Changed',
    entity: 'board',
    events: [
      'tasks.board.created',
      'tasks.board.updated',
      'tasks.board.archived',
      'tasks.board.restored',
      'tasks.board.member_added',
      'tasks.board.member_removed'
    ]
  },
  {
    key: 'plan_project_events',
    name: 'Plan Project Changed',
    entity: 'project',
    events: [
      'tasks.project.created',
      'tasks.project.updated',
      'tasks.project.member_added',
      'tasks.project.member_removed',
      'tasks.project.archived',
      'tasks.project.restored'
    ]
  },
  {
    key: 'plan_goal_events',
    name: 'Plan Goal Changed',
    entity: 'goal',
    events: [
      'tasks.goal.created',
      'tasks.goal.updated',
      'tasks.goal.archived',
      'tasks.goal.restored'
    ]
  }
];

export const coreEvents = coreFamilies.flatMap(family => family.events);
export const planEvents = planFamilies.flatMap(family => family.events);
// DailyBot's references show both string and numeric webhook IDs.
export const webhookIdSchema = z.union([z.string().regex(webhookIdPattern), z.number().int()]);
const timestampSchema = z.iso.datetime({ offset: true });

export const envelopeSchema = z.object({
  event: z.string().min(1),
  event_timestamp: timestampSchema,
  hook: z.object({ id: webhookIdSchema }),
  body: z.record(z.string(), z.unknown())
});

export const planEnvelopeSchema = envelopeSchema.extend({
  body: z.looseObject({
    event: z.string(),
    occurred_at: timestampSchema,
    organization_uuid: z.uuid(),
    entity: z.looseObject({
      type: z.enum(['task', 'board', 'project', 'goal']),
      uuid: z.uuid(),
      key: z.string().nullish()
    }),
    data: z.record(z.string(), z.unknown())
  })
});

export const coreEventId = (event: z.infer<typeof envelopeSchema>) =>
  createHash('sha256')
    .update(
      JSON.stringify([event.event, event.event_timestamp, event.body], (_key, value) =>
        value && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(
              Object.keys(value)
                .sort()
                .map(key => [key, value[key]])
            )
          : value
      )
    )
    .digest('hex');

export const planEventId = ({ body }: z.infer<typeof planEnvelopeSchema>) =>
  `${body.entity.uuid}:${body.event}:${body.occurred_at}`;
