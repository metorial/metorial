import { randomUUID } from 'node:crypto';
import { createApiServiceError, getUpstreamErrorStatus, parseWithServiceError } from 'slates';
import { z } from 'zod';
import { PerigonClient } from '../lib/client';

export const monitorTypes = z.enum(['EVENT', 'MENTIONS', 'TOPIC']);
const targetSchema = z.object({ monitorId: z.uuid(), monitorType: monitorTypes });
const httpsUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const url = new URL(value);
  return !url.username && !url.password && !url.hash;
});
export const registrationSchema = targetSchema.extend({
  contactPointId: z.uuid(),
  webhookUrl: httpsUrl,
  secret: z.string().min(1)
});
const pageSize = 100;
const maxPages = 10;
const pageSchema = z.object({
  page: z
    .number()
    .int()
    .min(0)
    .max(maxPages - 1)
});
const registrationError = (message: string) =>
  createApiServiceError(message, { reason: 'perigon_monitor_webhook_registration' });
type Monitor = Awaited<ReturnType<PerigonClient['getMonitor']>>;
type ContactPoint = Awaited<ReturnType<PerigonClient['getContactPoint']>>;
type Warn = (message: string) => unknown;

export async function listMonitorTargets(token: string, pageToken: unknown, warn: Warn) {
  const { page } =
    pageToken == null
      ? { page: 0 }
      : parseWithServiceError(
          pageSchema,
          pageToken,
          'Invalid Perigon monitor discovery page.'
        );
  const result = await new PerigonClient(token).listActiveMonitors(page, pageSize);
  const seen = new Set<string>();
  const targets = result.data.flatMap(monitor => {
    const type = monitorTypes.safeParse(monitor.classificationType);
    if (!type.success || monitor.status !== 'ACTIVE' || seen.has(monitor.uuid)) return [];
    seen.add(monitor.uuid);
    return [
      {
        webhookTargetIdentifier: monitor.uuid,
        webhookTargetPayload: { monitorId: monitor.uuid, monitorType: type.data },
        name: monitor.name || monitor.uuid,
        metadata: { name: monitor.name ?? monitor.uuid, monitorType: type.data },
        targetOwnership: 'multi_user' as const
      }
    ];
  });
  const more = (page + 1) * pageSize < result.total;
  const capped = more && page + 1 === maxPages;
  if (capped) warn('perigon_monitor_discovery_page_limit');
  return {
    targets,
    nextPageToken: more && !capped ? { page: page + 1 } : null,
    isPartial: capped
  };
}

function contactIds(monitor: Monitor) {
  return monitor.contactPointIds ?? [];
}

async function getMonitor(api: PerigonClient, id: string) {
  const monitor = await api.getMonitor(id);
  if (monitor.uuid !== id) throw registrationError('Perigon returned a different monitor.');
  return monitor;
}

async function detach(api: PerigonClient, monitor: Monitor, contactPointId: string) {
  const ids = contactIds(monitor);
  if (!ids.includes(contactPointId)) return;
  const remaining = ids.filter(id => id !== contactPointId);
  const updated = await api.setMonitorContactPoints(monitor.uuid, remaining);
  if (
    updated.uuid !== monitor.uuid ||
    contactIds(updated).includes(contactPointId) ||
    !remaining.every(id => contactIds(updated).includes(id))
  ) {
    throw registrationError('Perigon did not confirm the intended webhook detachment.');
  }
}

// Only an authorized, exhaustive read can confirm absence after an ambiguous 404.
async function readContactPoint(api: PerigonClient, contactPointId: string) {
  try {
    return await api.getContactPoint(contactPointId);
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
    for (let page = 0; page < maxPages; page++) {
      const { total, data } = await api.listWebhookContactPoints(page, pageSize);
      const found = data.find(contact => contact.uuid === contactPointId);
      if (found) return found;
      if (page * pageSize + data.length >= total) return null;
      if (data.length !== pageSize) break;
    }
    throw registrationError('Could not confirm removal of the Perigon webhook contact point.');
  }
}

async function removeContactPoint(api: PerigonClient, contactPointId: string) {
  try {
    const removed = await api.deleteContactPoint(contactPointId);
    if (removed.uuid !== contactPointId)
      throw registrationError('Perigon returned a different contact point.');
    if (removed.status === 'ARCHIVED') return;
  } catch (error) {
    if (getUpstreamErrorStatus(error) !== 404) throw error;
  }
  const remaining = await readContactPoint(api, contactPointId);
  if (remaining && remaining.status !== 'ARCHIVED') {
    throw registrationError(
      'Perigon did not confirm removal or archival of the contact point.'
    );
  }
}

async function recoverUnconfirmedContactPoint(
  api: PerigonClient,
  name: string,
  webhookUrl: string
) {
  const isAttemptContact = (contact: ContactPoint) =>
    contact.type === 'WEBHOOK' && contact.name === name && contact.webhookUrl === webhookUrl;

  // The list is organization-scoped and there is no server-side name filter.
  for (let page = 0; page < maxPages; page++) {
    const { data, total } = await api.listWebhookContactPoints(page, pageSize, 'desc');
    const listed = data.find(isAttemptContact);
    if (listed) {
      const current = await api.getContactPoint(listed.uuid);
      if (current.uuid !== listed.uuid || !isAttemptContact(current)) {
        throw registrationError(
          'The unconfirmed Perigon contact point could not be identified.'
        );
      }
      if (current.status !== 'ARCHIVED') await removeContactPoint(api, current.uuid);
      return;
    }
    if ((page + 1) * pageSize >= total) return;
  }
  throw registrationError('The Perigon contact point recovery page limit was reached.');
}

async function createMonitorContactPoint(api: PerigonClient, webhookUrl: string, warn: Warn) {
  const name = `Monitor event delivery ${randomUUID()}`;
  try {
    return await api.createWebhookContactPoint(webhookUrl, name);
  } catch (error) {
    const status = getUpstreamErrorStatus(error);
    // Transport failures, timeouts, 5xx, and malformed success responses can hide a committed POST.
    if (status === undefined || status < 400 || status === 408 || status >= 500) {
      try {
        await recoverUnconfirmedContactPoint(api, name, webhookUrl);
      } catch {
        warn('perigon_webhook_unconfirmed_contact_rollback_failed');
      }
    }
    throw error;
  }
}

export async function registerMonitorWebhook(
  token: string,
  input: {
    webhookTargetIdentifier: string;
    webhookTargetPayload: unknown;
    webhookUrl: string;
  },
  warn: Warn
) {
  const target = parseWithServiceError(
    targetSchema,
    input.webhookTargetPayload,
    'Invalid Perigon monitor target.'
  );
  const webhookUrl = parseWithServiceError(
    httpsUrl,
    input.webhookUrl,
    'Perigon requires an HTTPS webhook URL.'
  );
  if (input.webhookTargetIdentifier !== target.monitorId) {
    throw registrationError('The Perigon monitor target has changed.');
  }
  const api = new PerigonClient(token);
  const checkActive = (monitor: Monitor) => {
    if (monitor.status !== 'ACTIVE' || monitor.classificationType !== target.monitorType) {
      throw registrationError('The Perigon monitor is no longer active or has changed type.');
    }
  };
  checkActive(await getMonitor(api, target.monitorId));
  const { uuid: contactPointId } = await createMonitorContactPoint(api, webhookUrl, warn);
  let attachmentAttempted = false;
  try {
    const contact = await api.getContactPoint(contactPointId);
    if (
      contact.uuid !== contactPointId ||
      contact.type !== 'WEBHOOK' ||
      contact.status !== 'ACTIVE' ||
      contact.webhookUrl !== webhookUrl ||
      !(contact.verified ?? contact.isVerified ?? Boolean(contact.verifiedAt)) ||
      !contact.webhookSecret
    ) {
      throw registrationError(
        'Perigon did not return an active, verified webhook contact point with a signing secret.'
      );
    }
    // The provider exposes a replacement PATCH, not an atomic append. Use a fresh snapshot.
    const current = await getMonitor(api, target.monitorId);
    checkActive(current);
    const ids = [...new Set([...contactIds(current), contactPointId])];
    attachmentAttempted = true;
    const updated = await api.setMonitorContactPoints(target.monitorId, ids);
    if (
      updated.uuid !== target.monitorId ||
      !ids.every(id => contactIds(updated).includes(id))
    ) {
      throw registrationError(
        'Perigon did not confirm the new webhook and existing contact points.'
      );
    }
    return {
      webhookRegistrationIdentifier: contactPointId,
      webhookRegistrationPayload: {
        ...target,
        contactPointId,
        webhookUrl,
        secret: contact.webhookSecret
      }
    };
  } catch (error) {
    if (attachmentAttempted) {
      try {
        await detach(api, await getMonitor(api, target.monitorId), contactPointId);
      } catch {
        warn('perigon_webhook_attachment_rollback_failed');
      }
    }
    try {
      await removeContactPoint(api, contactPointId);
    } catch {
      warn('perigon_webhook_contact_rollback_failed');
    }
    throw error;
  }
}

export async function unregisterMonitorWebhook(token: string, saved: unknown) {
  const registration = parseWithServiceError(
    registrationSchema,
    saved,
    'Invalid Perigon monitor webhook registration.'
  );
  const api = new PerigonClient(token);
  const { monitorId, contactPointId, webhookUrl } = registration;
  // The org-scoped monitor lookup proves the credential can manage this target.
  const monitor = await getMonitor(api, monitorId);
  const contact = await readContactPoint(api, contactPointId);
  if (
    contact &&
    (contact.uuid !== contactPointId ||
      contact.type !== 'WEBHOOK' ||
      (contact.status !== 'ARCHIVED' &&
        (contact.webhookUrl !== webhookUrl || contact.webhookSecret !== registration.secret)))
  ) {
    throw registrationError(
      'The Perigon webhook contact point no longer matches the saved registration.'
    );
  }
  await detach(api, monitor, contactPointId);
  if (contact && contact.status !== 'ARCHIVED') await removeContactPoint(api, contactPointId);
  return {};
}
