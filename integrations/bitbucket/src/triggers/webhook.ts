import { createHash } from 'node:crypto';
import { skipWebhook, verifyHmacSignature } from '@slates/provider';
import type { z } from 'zod';
import {
  bitbucketUuid,
  eventNameSchema,
  pullRequestBodySchema,
  pushBodySchema,
  repositoryEnvelope,
  type repositoryEventSchema
} from './event-schemas';
import { registrationSchema } from './registration';

type WebhookContext = {
  input: { request: Request; webhookRegistrationPayload: unknown };
  warn: (message: object) => void;
  info: (message: object) => void;
};

export const processWebhook = async (ctx: WebhookContext) => {
  const { request } = ctx.input;
  const reject = (
    status: number,
    failure: string,
    body: string,
    headers?: Record<string, string>
  ) => {
    let reason = `bitbucket_webhook_${failure}`;
    let details = { reason, status, message: body };
    if (status >= 400) ctx.warn(details);
    else ctx.info(details);
    return skipWebhook(reason, { status, body, headers });
  };
  const registration = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
  if (!registration.success)
    return reject(500, 'registration_invalid', 'Invalid webhook registration.');
  if (request.method !== 'POST')
    return reject(405, 'method_not_allowed', 'POST required.', { Allow: 'POST' });

  const signature = request.headers.get('x-hub-signature');
  if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature)) {
    return reject(401, 'signature_invalid', 'Invalid webhook signature.');
  }
  const raw = new Uint8Array(await request.arrayBuffer());
  if (
    !verifyHmacSignature({
      secret: registration.data.signingSecret,
      payload: raw,
      signature,
      algorithm: 'sha256',
      digest: 'hex',
      prefix: 'sha256='
    })
  )
    return reject(401, 'signature_invalid', 'Invalid webhook signature.');

  const hookId = bitbucketUuid.safeParse(request.headers.get('x-hook-uuid'));
  const deliveryId = bitbucketUuid.safeParse(request.headers.get('x-request-uuid'));
  const eventHeader = request.headers.get('x-event-key');
  if (!hookId.success || !deliveryId.success || !eventHeader) {
    return reject(400, 'headers_invalid', 'Missing or invalid Bitbucket delivery headers.');
  }
  if (hookId.data !== registration.data.hookId) {
    return reject(403, 'hook_mismatch', 'Webhook identity mismatch.');
  }
  let body: unknown;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
  } catch {
    return reject(400, 'json_invalid', 'Invalid webhook JSON.');
  }
  const envelope = repositoryEnvelope.safeParse(body);
  if (!envelope.success)
    return reject(400, 'repository_invalid', 'Invalid Bitbucket repository identity.');
  const repo = envelope.data.repository;
  if (
    repo.uuid !== registration.data.repositoryId ||
    repo.full_name.split('/')[0]?.toLowerCase() !== registration.data.workspace
  ) {
    return reject(403, 'repository_mismatch', 'Repository identity mismatch.');
  }
  const event = eventNameSchema.safeParse(eventHeader);
  if (!event.success) return reject(200, 'event_unsupported', 'Unsupported Bitbucket event.');

  // Bitbucket signs the body only; it provides no signed timestamp or delivery ID.
  // Hash the authenticated body to deduplicate retries even if unsigned headers change.
  const eventId = createHash('sha256').update(raw).digest('hex');
  const sharedOutput = {
    deliveryId: deliveryId.data,
    repositoryId: repo.uuid,
    repositoryName: repo.name,
    repositoryFullName: repo.full_name,
    repositoryUrl: repo.links?.html?.href
  };
  let payload: z.infer<typeof repositoryEventSchema>;
  if (event.data === 'repo:push') {
    const parsed = pushBodySchema.safeParse(body);
    if (!parsed.success)
      return reject(400, 'payload_invalid', 'Invalid Bitbucket push payload.');
    const { changes } = parsed.data.push;
    payload = {
      event: event.data,
      eventId,
      output: {
        ...sharedOutput,
        actorId: parsed.data.actor?.uuid ?? parsed.data.actor?.account_id,
        refNames: [
          ...new Set(
            changes.flatMap(change =>
              [change.new?.name ?? change.old?.name].filter(name => name !== undefined)
            )
          )
        ],
        changes
      }
    };
  } else {
    const parsed = pullRequestBodySchema.safeParse(body);
    if (!parsed.success)
      return reject(400, 'payload_invalid', 'Invalid Bitbucket pull request payload.');
    const pr = parsed.data.pullrequest;
    const expectedState =
      event.data === 'pullrequest:created'
        ? 'OPEN'
        : event.data === 'pullrequest:fulfilled'
          ? 'MERGED'
          : 'DECLINED';
    if (pr.state.toUpperCase() !== expectedState) {
      return reject(
        400,
        'payload_invalid',
        'Bitbucket pull request state does not match the delivery event.'
      );
    }
    if (pr.destination.repository && pr.destination.repository.uuid !== repo.uuid) {
      return reject(403, 'repository_mismatch', 'Pull request repository identity mismatch.');
    }
    payload = {
      event: event.data,
      eventId,
      output: {
        ...sharedOutput,
        actorId: parsed.data.actor?.uuid ?? parsed.data.actor?.account_id,
        pullRequestId: pr.id,
        title: pr.title,
        state: expectedState,
        sourceBranch: pr.source.branch.name,
        destinationBranch: pr.destination.branch.name,
        sourceRepositoryId: pr.source.repository?.uuid,
        destinationRepositoryId: pr.destination.repository?.uuid,
        sourceCommit: pr.source.commit?.hash,
        destinationCommit: pr.destination.commit?.hash,
        mergeCommit: pr.merge_commit?.hash,
        createdAt: pr.created_on,
        updatedAt: pr.updated_on,
        pullRequestUrl: pr.links?.html?.href
      }
    };
  }
  return {
    // Automatic target subscriptions identify recipients; there is no matcher broadcast.
    events: [{ payload, idempotencyKey: eventId, matchers: [] }],
    response: { status: 200, body: '' }
  };
};
