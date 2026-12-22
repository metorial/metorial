import { z } from 'zod';

type EventDefinition = {
  key: string;
  name: string;
  field: string;
  permission?: string;
};

const calendar = (action: string, label: string): EventDefinition => ({
  key: `calendar_event_${action}`,
  name: `Calendar Event ${label}`,
  field: 'calendar_event',
  permission: 'calendar_event_read'
});

export const definitions: Record<string, EventDefinition> = {
  'message.received': {
    key: 'message_received',
    name: 'Message Received',
    field: 'message',
    permission: 'message_read'
  },
  'message.received.spam': {
    key: 'message_received_spam',
    name: 'Spam Message Received',
    field: 'message',
    permission: 'label_spam_read'
  },
  'message.received.blocked': {
    key: 'message_received_blocked',
    name: 'Blocked Message Received',
    field: 'message',
    permission: 'label_blocked_read'
  },
  'message.received.unauthenticated': {
    key: 'message_received_unauthenticated',
    name: 'Unauthenticated Message Received',
    field: 'message',
    permission: 'label_unauthenticated_read'
  },
  'message.sent': { key: 'message_sent', name: 'Message Sent', field: 'send' },
  'message.delivered': {
    key: 'message_delivered',
    name: 'Message Delivered',
    field: 'delivery'
  },
  'message.bounced': { key: 'message_bounced', name: 'Message Bounced', field: 'bounce' },
  'message.complained': {
    key: 'message_complained',
    name: 'Message Complaint',
    field: 'complaint'
  },
  'message.rejected': { key: 'message_rejected', name: 'Message Rejected', field: 'reject' },
  'message.opened': { key: 'message_opened', name: 'Message Opened', field: 'open' },
  'message.security.completed': {
    key: 'message_security_completed',
    name: 'Message Security Check Completed',
    field: 'message',
    permission: 'message_read'
  },
  'message.security.review': {
    key: 'message_security_review',
    name: 'Message Held for Review',
    field: 'message',
    permission: 'message_read'
  },
  'message.security.override': {
    key: 'message_security_override',
    name: 'Held Message Released',
    field: 'message',
    permission: 'message_read'
  },
  'domain.verified': {
    key: 'domain_verified',
    name: 'Domain Verified',
    field: 'domain',
    permission: 'domain_read'
  },
  'audit_log.created': {
    key: 'audit_log_created',
    name: 'Audit Log Entry Created',
    field: 'audit_log',
    permission: 'audit_log_read'
  },
  'calendar.event.created': calendar('created', 'Created'),
  'calendar.event.updated': calendar('updated', 'Updated'),
  'calendar.event.deleted': calendar('deleted', 'Deleted'),
  'calendar.event.responded': calendar('responded', 'Responded'),
  'calendar.event.starting': calendar('starting', 'Starting'),
  'calendar.event.ending': calendar('ending', 'Ending')
};

const id = z.string().min(1);
export const envelope = z.looseObject({
  type: z.literal('event'),
  event_type: id,
  event_id: id
});
const identifiers = z.looseObject({
  inbox_id: id.optional(),
  organization_id: id.optional(),
  pod_id: id.optional(),
  message_id: id.optional(),
  thread_id: id.optional(),
  domain_id: id.optional(),
  event_id: id.optional(),
  timestamp: z.string().optional()
});
const object = z.record(z.string(), z.unknown());
export const outputSchema = z.object({
  eventId: id,
  eventType: id,
  organizationId: id.optional(),
  podId: id.optional(),
  inboxId: id.optional(),
  messageId: id.optional(),
  threadId: id.optional(),
  domainId: id.optional(),
  calendarEventId: id.optional(),
  timestamp: z.string().optional(),
  payload: envelope
});

// Use the typed webhook endpoints, but also accept the flattened examples in the event guide.
export const decodeEvent = (candidate: unknown): z.infer<typeof outputSchema> | undefined => {
  const parsed = envelope.safeParse(candidate);
  if (!parsed.success) return;
  const payload = parsed.data;
  const { event_type: type, event_id: eventId } = payload;
  if (!Object.hasOwn(definitions, type)) return;
  const { field } = definitions[type]!;
  const flattened =
    ['message.sent', 'message.opened'].includes(type) || type.startsWith('message.security.');
  const detail = identifiers.safeParse(payload[field] ?? (flattened ? payload : undefined));
  const root = identifiers.safeParse(payload);
  if (!detail.success || !root.success) return;
  const info = detail.data;
  const inboxId = info.inbox_id ?? root.data.inbox_id;
  const organizationId = info.organization_id ?? root.data.organization_id;
  const podId = info.pod_id ?? root.data.pod_id;
  if (
    (info.inbox_id && root.data.inbox_id && info.inbox_id !== root.data.inbox_id) ||
    (info.organization_id &&
      root.data.organization_id &&
      info.organization_id !== root.data.organization_id) ||
    (info.pod_id && root.data.pod_id && info.pod_id !== root.data.pod_id)
  )
    return;
  if (type.startsWith('message.') && (!inboxId || !info.message_id)) return;
  if (type.startsWith('message.received') && !info.thread_id) return;
  if (type.startsWith('message.security.')) {
    const key = type === 'message.security.override' ? 'manual_override' : 'agent_armor';
    if (!organizationId || !object.safeParse(info[key]).success) return;
  }
  if (type === 'domain.verified' && !info.domain_id) return;
  if (type === 'audit_log.created' && (!organizationId || info.event_id !== eventId)) return;
  if (type.startsWith('calendar.') && (!inboxId || !info.event_id)) return;
  return {
    eventId,
    eventType: type,
    organizationId,
    podId,
    inboxId,
    messageId: info.message_id,
    threadId: info.thread_id,
    domainId: info.domain_id,
    calendarEventId: type.startsWith('calendar.') ? info.event_id : undefined,
    timestamp:
      info.timestamp ??
      [payload.scheduled_at, info.occurred_at, info.updated_at].find(
        (value): value is string => typeof value === 'string'
      ),
    payload
  };
};
