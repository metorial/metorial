import { ServiceError } from '@lowerdeck/error';
import {
  createApiServiceError,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const datetime = z.iso.datetime({ offset: true });
const secretSchema = z
  .string()
  .regex(/^whsec_[A-Za-z0-9+/]+={0,2}$/)
  .max(512)
  .refine(secret => Buffer.from(secret.slice(6), 'base64').length >= 24);
const endpointSchema = z
  .url({ protocol: /^https$/ })
  .max(2048)
  .refine(value => {
    const parsed = new URL(value);
    return !parsed.username && !parsed.password && !parsed.hash;
  });
const targetSchema = z.object({ projectId: id });
const registrationSchema = targetSchema.extend({
  webhookId: id,
  endpoint: endpointSchema,
  secret: secretSchema
});
const hookSchema = targetSchema.extend({
  id,
  endpoint: endpointSchema,
  eventTypes: z.array(z.string())
});
const pageSchema = z.object({
  // Other webhooks in the project can use URL forms that ours does not.
  data: z.array(hookSchema.extend({ endpoint: z.string() })).max(100),
  nextCursor: z.string().min(1).max(4096).nullable()
});

const navigationType = 'sessions.navigations.blocked';
const invocationTypes = [
  'functions.invocations.completed',
  'functions.invocations.failed'
] as const;
const buildTypes = ['functions.builds.completed', 'functions.builds.failed'] as const;
const eventTypes = [navigationType, ...invocationTypes, ...buildTypes];
const navigationOutput = z.object({
  projectId: id,
  sessionId: id,
  policyId: id.optional(),
  decidedAt: datetime,
  frameType: z.enum(['top_frame', 'sub_frame', 'unknown']),
  reason: z.enum([
    'domain_override',
    'category_rule',
    'policy_default',
    'unknown_domain',
    'unknown'
  ])
});
const invocationOutput = z.object({
  projectId: id,
  invocationId: id,
  functionId: id,
  versionId: id,
  transitionedAt: datetime
});
const buildOutput = z.object({
  projectId: id,
  functionBuildId: id,
  functionIds: z.array(id),
  transitionedAt: datetime
});
const navigationEvent = z.object({
  id,
  type: z.literal(navigationType),
  data: navigationOutput
});
const invocationEvent = z.object({
  id,
  type: z.enum(invocationTypes),
  data: invocationOutput
});
const buildEvent = z.object({ id, type: z.enum(buildTypes), data: buildOutput });
const eventSchema = z.union([navigationEvent, invocationEvent, buildEvent]);
type Event = z.infer<typeof eventSchema>;
const eventId = (event: Event) => `${event.data.projectId}/${event.id}`;
const envelope = z.object({ id, type: z.string(), resourceId: id, data: z.unknown() });

const recoveryError = (status?: number) =>
  createApiServiceError(
    'Browserbase webhook creation could not be verified. If this keeps failing, check the webhooks of this project in Browserbase Settings.',
    { reason: 'browserbase_webhook_create_unconfirmed', upstreamStatus: status }
  );

const validatedProject = async (client: Client, projectId: string) => {
  const projects = parseWithServiceError(
    z.array(z.object({ projectId: id, name: z.string().min(1) })),
    await client.listProjects(),
    'Browserbase returned an invalid project list.'
  );
  const project = projects.find(project => project.projectId === projectId);
  return { project, single: projects.length === 1 };
};

const findHook = async (client: Client, saved: z.infer<typeof registrationSchema>) => {
  let cursor: string | undefined;
  const seen = new Set<string>();
  const project = await validatedProject(client, saved.projectId);
  if (!project.project)
    throw createApiServiceError('The Browserbase project is no longer authorized.');
  let confirmedProject = project.single;
  for (let pageNumber = 0; pageNumber < 10; pageNumber++) {
    const page = parseWithServiceError(
      pageSchema,
      await client.listWebhooks(cursor),
      'Browserbase returned an invalid webhook list.'
    );
    if (page.data.some(hook => hook.projectId !== saved.projectId))
      throw createApiServiceError('The Browserbase API key is scoped to a different project.');
    confirmedProject ||= page.data.length > 0;
    const hook = page.data.find(hook => hook.id === saved.webhookId);
    if (hook) {
      if (hook.endpoint !== saved.endpoint)
        throw createApiServiceError(
          'The Browserbase webhook URL has changed; verify it before removing it.'
        );
      return true;
    }
    if (page.nextCursor === null && confirmedProject) return false;
    if (page.nextCursor === null || seen.has(page.nextCursor)) break;
    seen.add(page.nextCursor);
    cursor = page.nextCursor;
  }
  throw createApiServiceError(
    'Could not confirm the Browserbase webhook in the saved project.'
  );
};

export const projectEvents = triggerGroup(spec, {
  key: 'project_events',
  name: 'Browserbase Project Events',
  description:
    'Receive blocked session navigations and terminal Function invocation and build events.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        if (ctx.input.pageToken !== null)
          throw createApiServiceError('Invalid Browserbase project page token.');
        const client = new Client(ctx.auth);
        const { project } = await validatedProject(client, ctx.config.projectId);
        return {
          targets: project
            ? [
                {
                  name: project.name,
                  metadata: {},
                  targetOwnership: 'multi_user',
                  webhookTargetIdentifier: project.projectId,
                  webhookTargetPayload: { projectId: project.projectId }
                }
              ]
            : [],
          nextPageToken: null
        };
      },
      webhookRegister: async ctx => {
        const { projectId } = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Browserbase webhook target.'
        );
        const endpoint = parseWithServiceError(
          endpointSchema,
          ctx.input.webhookUrl,
          'Browserbase requires a valid HTTPS callback URL.'
        );
        const client = new Client(ctx.auth);
        if (
          ctx.config.projectId !== projectId ||
          ctx.input.webhookTargetIdentifier !== projectId ||
          !(await validatedProject(client, projectId)).project
        )
          throw createApiServiceError(
            'The Browserbase webhook target is no longer authorized.'
          );

        const create = () => client.createWebhook(endpoint, eventTypes);
        let result: unknown;
        try {
          result = await create().catch(async error => {
            if (getUpstreamErrorStatus(error) !== 409) throw error;
            // An earlier webhook is still at this target's own callback URL. Its secret is
            // only shown on creation, so replace it.
            // https://docs.browserbase.com/platform/webhooks/registering-endpoints
            const { data } = parseWithServiceError(
              pageSchema,
              await client.listWebhooks(),
              'Browserbase returned an invalid webhook list.'
            );
            const leftover = data.find(hook => hook.endpoint === endpoint);
            if (!leftover) throw error;
            await client.deleteWebhook(leftover.id);
            return create();
          });
        } catch (error) {
          const status = getUpstreamErrorStatus(error);
          if (status === undefined || status === 408 || status === 409 || status >= 500)
            throw recoveryError(status);
          throw error;
        }
        const created = hookSchema.extend({ secret: secretSchema }).safeParse(result);
        if (
          !created.success ||
          created.data.projectId !== projectId ||
          created.data.endpoint !== endpoint ||
          created.data.eventTypes.length !== eventTypes.length ||
          !eventTypes.every(type => created.data.eventTypes.includes(type))
        ) {
          // A direct 201 plus this identity proves that this attempt created that resource.
          const ownHook = hookSchema
            .pick({ id: true, projectId: true, endpoint: true })
            .safeParse(result);
          if (
            !ownHook.success ||
            ownHook.data.projectId !== projectId ||
            ownHook.data.endpoint !== endpoint
          )
            throw recoveryError();
          try {
            await client.deleteWebhook(ownHook.data.id);
          } catch {
            throw recoveryError();
          }
          throw createApiServiceError('Browserbase did not create the expected webhook.');
        }
        return {
          webhookRegistrationIdentifier: `${projectId}/${created.data.id}`,
          webhookRegistrationPayload: {
            projectId,
            webhookId: created.data.id,
            endpoint,
            secret: created.data.secret
          }
        };
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Browserbase webhook.'
        );
        const client = new Client(ctx.auth);
        if (!(await findHook(client, saved))) return;
        try {
          await client.deleteWebhook(saved.webhookId);
        } catch (error) {
          if (
            !(error instanceof ServiceError) ||
            error.data.upstreamStatus !== 404 ||
            (await findHook(client, saved))
          )
            throw error;
        }
      }
    },
    process: async ctx => {
      const skip = (reason: string, status: number) => {
        ctx.warn(`browserbase_webhook_${reason}`);
        return skipWebhook(`browserbase_webhook_${reason}`, {
          status,
          body: '',
          ...(status === 405 ? { headers: { Allow: 'POST' } } : {})
        });
      };
      const saved = registrationSchema.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      const { request } = ctx.input;
      if (request.method !== 'POST') return skip('method_invalid', 405);
      const deliveryId = request.headers.get('webhook-id');
      const timestamp = request.headers.get('webhook-timestamp');
      const signature = request.headers.get('webhook-signature');
      if (
        !deliveryId ||
        !/^[\w-]{1,256}$/.test(deliveryId) ||
        !timestamp ||
        !/^\d{1,12}$/.test(timestamp) ||
        !signature ||
        signature.length > 2048 ||
        Math.abs(Date.now() / 1000 - Number(timestamp)) > 300
      )
        return skip('signature_invalid', 400);
      const body = Buffer.from(await request.arrayBuffer());
      const payload = Buffer.concat([Buffer.from(`${deliveryId}.${timestamp}.`), body]);
      const secret = Buffer.from(saved.data.secret.slice(6), 'base64');
      if (
        !signature.split(' ').some(
          value =>
            /^v1,[A-Za-z0-9+/]{43}=$/.test(value) &&
            verifyHmacSignature({
              secret,
              payload,
              signature: value,
              digest: 'base64',
              prefix: 'v1,'
            })
        )
      )
        return skip('signature_invalid', 400);

      // The endpoint's own signing secret binds the project; the envelope has no project field.
      // https://docs.browserbase.com/platform/webhooks/event-types
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
      } catch {
        return skip('body_invalid', 400);
      }
      const outer = envelope.safeParse(raw);
      if (!outer.success) return skip('body_invalid', 400);
      const { id, type, resourceId, data } = outer.data;
      if (!eventTypes.some(expected => expected === type))
        return skip('event_unsupported', 200);
      if (typeof data !== 'object' || data === null || Array.isArray(data))
        return skip('body_invalid', 400);
      const eventData: Record<string, unknown> = { ...data, projectId: saved.data.projectId };
      if (
        type === navigationType &&
        typeof eventData.reason === 'string' &&
        !navigationOutput.shape.reason.options.some(reason => reason === eventData.reason)
      )
        eventData.reason = 'unknown';
      const parsed = eventSchema.safeParse({ id, type, data: eventData });
      if (!parsed.success) return skip('body_invalid', 400);
      const event = parsed.data;
      const resource =
        'sessionId' in event.data
          ? event.data.sessionId
          : 'invocationId' in event.data
            ? event.data.invocationId
            : event.data.functionBuildId;
      if (resource !== resourceId) return skip('resource_mismatch', 403);
      return {
        events: [{ payload: event, matchers: [], idempotencyKey: eventId(event) }],
        response: { status: 204, body: null }
      };
    }
  })
  // Automatic webhook routing follows the verified project's subscription.
  .routingMatchers(async () => [])
  .build();

export const navigationBlocked = SlateTrigger.create(spec, {
  key: 'navigation_blocked',
  name: 'Navigation Blocked',
  description: 'Fires when a navigation policy blocks a session navigation.'
})
  .triggerGroup(projectEvents)
  .input(navigationEvent)
  .output(navigationOutput)
  .eventAttributes(['projectId', 'sessionId', 'policyId'])
  .matches(payload => navigationEvent.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: eventId(input), output: input.data }))
  .build();

export const functionInvocationFinished = SlateTrigger.create(spec, {
  key: 'function_invocation_finished',
  name: 'Function Invocation Finished',
  description: 'Fires when a Browserbase Function invocation succeeds or fails.'
})
  .triggerGroup(projectEvents)
  .input(invocationEvent)
  .output(invocationOutput)
  .eventAttributes(['projectId', 'invocationId', 'functionId'])
  .matches(payload => invocationEvent.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: eventId(input), output: input.data }))
  .build();

export const functionBuildFinished = SlateTrigger.create(spec, {
  key: 'function_build_finished',
  name: 'Function Build Finished',
  description: 'Fires when a Browserbase Function build succeeds or fails.'
})
  .triggerGroup(projectEvents)
  .input(buildEvent)
  .output(buildOutput)
  .eventAttributes(['projectId', 'functionBuildId', 'functionIds'])
  .matches(payload => buildEvent.safeParse(payload).success)
  .map(async ({ input }) => ({ type: input.type, id: eventId(input), output: input.data }))
  .build();
