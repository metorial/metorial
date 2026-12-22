import { SlateTrigger, skipWebhook, timingSafeStringEqual, triggerGroup } from 'slates';
import { z } from 'zod';
import { RipplingClient } from '../lib/client';
import { invalid, requireV1 } from '../lib/validation';
import { spec } from '../spec';

const types = [
  'employee.hired',
  'employee.terminated',
  'employee.created',
  'employee.deleted',
  'employee.updated'
] as const;
const identifier = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const bearer = z
  .string()
  .min(32)
  .max(512)
  .regex(/^[A-Za-z0-9._~+/-]+=*$/);
const appName = identifier.describe(
  'App name in the legacy Rippling App Shop installation URL.'
);
const registration = z.object({
  appName,
  bearerToken: bearer.describe(
    'Unique bearer token for this webhook. Use the same token in Rippling.'
  )
});
const outputSchema = z.object({ companyId: identifier, employeeId: identifier });
const eventSchema = outputSchema.extend({ type: z.enum(types) });
const matcher = (app: string, companyId: string) => ({ appName: app, companyId });
const eventId = (value: z.infer<typeof eventSchema>) =>
  `${value.companyId}:${value.type}:${value.employeeId}`;

export const workforce = triggerGroup(spec, {
  key: 'workforce',
  name: 'Workforce',
  eventSchema
})
  .webhook({
    manualRegistration: {
      userConfigSchema: registration,
      fullConfigSchema: registration,
      setup: async ctx => ({
        webhookSetupDocument: [
          '1. Use your existing legacy Rippling App Shop partner app. Find its app name in its installation URL.',
          '2. Generate a unique random webhook bearer token of at least 32 characters. Enter the app name and token here, and finish setup before entering or testing the URL in Rippling.',
          '3. In the Rippling app listing, open **Integration → Webhook**. Set the Webhook URL to the exact URL below.',
          '',
          ctx.input.webhookUrl,
          '',
          '4. Enable bearer authentication and enter the same token, without the `Bearer` prefix. Save the settings.',
          '5. Enable events on a partner OAuth connection installed for this app. A customer API token does not receive these events.'
        ].join('\n'),
        partialWebhookRegistrationPayload: {}
      }),
      finish: async ctx => {
        const parsed = registration.safeParse(ctx.input.userWebhookRegistrationPayload);
        if (!parsed.success)
          throw invalid(
            'Enter the Rippling partner app name and its webhook bearer token (at least 32 characters).'
          );
        return { webhookRegistrationPayload: parsed.data };
      }
    },
    process: async ctx => {
      const { request } = ctx.input;
      const reject = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `rippling_webhook_${reason}`;
        ctx.warn(code);
        return skipWebhook(code, { status, headers, body: '' });
      };
      const saved = registration.safeParse(ctx.input.webhookRegistrationPayload);
      if (!saved.success) return reject('invalid_registration', 500);
      if (request.method !== 'POST')
        return reject('method_not_allowed', 405, { Allow: 'POST' });
      const authorization = request.headers.get('authorization');
      const token = authorization?.match(/^Bearer ([A-Za-z0-9._~+/-]+=*)$/i)?.[1];
      if (!token || !timingSafeStringEqual(saved.data.bearerToken, token))
        return reject('token_invalid', 401);
      let raw: string;
      try {
        raw = new TextDecoder('utf-8', { fatal: true }).decode(await request.arrayBuffer());
      } catch {
        return reject('invalid_form', 400);
      }
      if (/%(?![0-9a-f]{2})/i.test(raw)) return reject('invalid_form', 400);
      const form = new URLSearchParams(raw);
      if (form.getAll('event_name').length !== 1 || form.getAll('company_id').length !== 1)
        return reject('invalid_form', 400);
      const name = form.get('event_name');
      const companyId = identifier.safeParse(form.get('company_id'));
      if (!companyId.success || !name) return reject('invalid_form', 400);
      if (!types.some(type => type === name)) return reject('unsupported_event', 200);
      if (form.getAll('id').length !== 1) return reject('invalid_form', 400);
      const event = eventSchema.safeParse({
        type: name,
        companyId: companyId.data,
        employeeId: form.get('id')
      });
      if (!event.success) return reject('invalid_form', 400);
      return {
        // The authenticated endpoint identifies the app; the payload names the
        // company. Rippling supplies no delivery ID to distinguish repeated edits.
        events: [
          { payload: event.data, matchers: [matcher(saved.data.appName, companyId.data)] }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async ctx => {
    if (ctx.auth.authMethod !== 'oauth') return [];
    requireV1(ctx.config.apiVersion);
    const app = appName.safeParse(ctx.auth.appName);
    if (!app.success) throw invalid('Reconnect with the legacy Rippling partner app name.');
    const company = await new RipplingClient({ token: ctx.auth.token }).getCompany();
    const companyId = identifier.safeParse(company.id);
    if (!companyId.success) throw invalid('Rippling returned an invalid company identifier.');
    return [matcher(app.data, companyId.data)];
  })
  .build();

function trigger(key: string, name: string, type: (typeof types)[number]) {
  return SlateTrigger.create(spec, { key, name })
    .triggerGroup(workforce)
    .authMethods(['oauth'])
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['employeeId', 'companyId'])
    .matches(payload => {
      const result = eventSchema.safeParse(payload);
      return result.success && result.data.type === type;
    })
    .map(async ({ input: { type, ...output } }) => ({
      type,
      id: eventId({ type, ...output }),
      output
    }))
    .build();
}

export const employeeHired = trigger('employee_hired', 'Employee Hired', 'employee.hired');
export const employeeTerminated = trigger(
  'employee_terminated',
  'Employee Terminated',
  'employee.terminated'
);
export const employeeAppAccessGranted = trigger(
  'employee_app_access_granted',
  'Employee App Access Granted',
  'employee.created'
);
export const employeeAppAccessRemoved = trigger(
  'employee_app_access_removed',
  'Employee App Access Removed',
  'employee.deleted'
);
export const appEmployeeUpdated = trigger(
  'app_employee_updated',
  'App Employee Updated',
  'employee.updated'
);
