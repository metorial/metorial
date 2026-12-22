import {
  allOf,
  getUpstreamErrorStatus,
  parseWithServiceError,
  SlateTrigger,
  skipWebhook,
  triggerGroup,
  verifyHmacSignature
} from '@slates/provider';
import { z } from 'zod';
import { SnapchatClient } from '../lib/client';
import { snapchatServiceError } from '../lib/errors';
import { spec } from '../spec';

const uuid = z.guid();
const success = z.enum(['SUCCESS', 'success']);
const secureUrl = z.url({ protocol: /^https$/ }).refine(value => {
  const parsed = URL.parse(value);
  return parsed != null && !parsed.username && !parsed.password && !parsed.hash;
});
const cursor = z.string().min(1).max(8192);
const MAX_DISCOVERY_PAGES = 30;
const pageTokenSchema = z.object({
  adAccountId: uuid,
  cursor: cursor.optional(),
  budget: z.number().int().min(1).max(MAX_DISCOVERY_PAGES)
});
const organizationsSchema = z.object({
  request_status: success,
  paging: z.object({ next_link: z.string().optional() }).optional(),
  organizations: z
    .array(
      z.object({
        sub_request_status: success,
        organization: z.object({
          roles: z.array(z.string()).default([]),
          ad_accounts: z.array(z.object({ id: uuid })).default([])
        })
      })
    )
    .max(1000)
});
const formsSchema = z.object({
  request_status: success,
  paging: z.object({ next_link: z.string().optional() }).optional(),
  lead_generation_forms: z
    .array(
      z.object({
        sub_request_status: success,
        lead_generation_form: z.object({ id: uuid, name: z.string(), ad_account_id: uuid })
      })
    )
    .max(1000)
});
const existingSchema = z.object({
  requestStatus: z.literal('200'),
  partnerIntegrations: z
    .array(
      z.object({
        integrationId: uuid,
        adAccountId: uuid,
        partnerType: z.literal('PUBLIC_WEBHOOK'),
        genericWebhookHandlerInfo: z.object({ webhookUrl: z.string() })
      })
    )
    .max(1)
});
const targetSchema = z.object({ adAccountId: uuid, formId: uuid });
const registrationSchema = targetSchema.extend({
  integrationId: uuid,
  webhookUrl: secureUrl,
  hmacSecret: z.string().min(1).max(1024)
});
const createSchema = z.object({
  requestStatus: z.literal('200'),
  webhookIntegrations: z.tuple([
    z.object({
      subRequestStatus: z.literal('200'),
      webhookIntegration: z.object({
        formId: uuid,
        adAccountId: uuid,
        webhookUrl: secureUrl,
        integrationId: uuid,
        partnerType: z.literal('PUBLIC_WEBHOOK'),
        hmacSecret: registrationSchema.shape.hmacSecret
      })
    })
  ])
});
const answers = z.object({
  full_name: z.string().optional(),
  first_name: z.string().optional(),
  last_name: z.string().optional(),
  email: z.string().optional(),
  phone_number: z.string().optional(),
  postal_code: z.string().optional(),
  address_line_1: z.string().optional(),
  address_line_2: z.string().optional(),
  address_level_1: z.string().optional(),
  address_level_2: z.string().optional(),
  birthday: z.string().optional(),
  job_title: z.string().optional(),
  company_name: z.string().optional(),
  custom_field_1: z.string().optional(),
  custom_field_2: z.string().optional(),
  custom_field_3: z.string().optional(),
  custom_field_4: z.string().optional(),
  custom_field_5: z.string().optional(),
  custom_field_6: z.string().optional(),
  custom_field_7: z.string().optional(),
  custom_field_8: z.string().optional(),
  consent_1: z.string().optional(),
  consent_2: z.string().optional()
});
const deliverySchema = answers.extend({
  lead_id: uuid,
  ad_account_id: uuid,
  form_id: uuid,
  campaign_id: uuid,
  ad_id: uuid,
  ad_squad_id: uuid,
  create_time: z.string().regex(/^\d{13}$/),
  lead_preferred_status: z.enum(['LEAD_PREFERRED', 'LEAD_NOT_PREFERRED']).optional()
});
// Snap's /test endpoint sends fixed dummy IDs instead of the registered target:
// https://developers.snap.com/marketing-api/Ads-API/lead-generation-ads#dummy-data-sent-with-test-event
const testDeliverySchema = deliverySchema.extend({
  form_id: z.literal('02705624-4602-4474-8705-706385f3f2de'),
  ad_account_id: z.literal('80b0230c-b1cd-410c-bf1f-3eecf5060426'),
  campaign_id: z.literal('765ac990-085b-4f26-bf81-5c37864cdeb1'),
  ad_id: z.literal('fb226924-c26e-4105-b5a2-7348dd326629'),
  ad_squad_id: z.literal('d5a0b61d-2c35-4b89-98e9-5626731d421c'),
  lead_id: z.literal('13cbb197-9274-401d-aa87-0482bad1a307'),
  create_time: z.iso.datetime()
});
const outputSchema = targetSchema.extend({
  leadId: uuid,
  campaignId: uuid,
  adId: uuid,
  adSquadId: uuid,
  submittedAt: z.iso.datetime(),
  preference: deliverySchema.shape.lead_preferred_status,
  answers
});
const eventSchema = outputSchema.extend({ type: z.literal('lead.submitted') });

type Target = z.infer<typeof targetSchema>;
const identifier = ({ adAccountId, formId }: Target) => `${adAccountId}:${formId}`;
const hasPermissionError = (error: unknown) =>
  [403, 404].includes(Number(getUpstreamErrorStatus(error)));

async function adminAccounts(client: SnapchatClient) {
  const result = parseWithServiceError(
    organizationsSchema,
    await client.listOrganizationsWithAdAccounts(),
    'Snapchat returned an invalid organization listing.'
  );
  const accounts = new Set<string>();
  for (const { organization } of result.organizations) {
    if (!organization.roles.includes('admin')) continue;
    for (const account of organization.ad_accounts) accounts.add(account.id);
  }
  return { accounts: [...accounts].sort(), partial: Boolean(result.paging?.next_link) };
}

async function confirmTarget(client: SnapchatClient, target: Target) {
  const { accounts } = await adminAccounts(client);
  if (!accounts.includes(target.adAccountId)) {
    throw snapchatServiceError(
      'A Snapchat organization administrator must manage this ad account.'
    );
  }
  const forms = parseWithServiceError(
    formsSchema,
    await client.getLeadForm(target.formId),
    'Snapchat returned an invalid lead form.'
  );
  if (
    forms.lead_generation_forms.length !== 1 ||
    forms.lead_generation_forms[0]?.lead_generation_form.id !== target.formId ||
    forms.lead_generation_forms[0]?.lead_generation_form.ad_account_id !== target.adAccountId
  ) {
    throw snapchatServiceError(
      'The Snapchat lead form does not belong to the selected ad account.'
    );
  }
}

async function currentHook(client: SnapchatClient, target: Target) {
  const {
    partnerIntegrations: [hook]
  } = parseWithServiceError(
    existingSchema,
    await client.listLeadWebhooks(target.formId),
    'Snapchat returned an invalid lead webhook listing.'
  );
  if (hook && hook.adAccountId !== target.adAccountId) {
    throw snapchatServiceError('Snapchat returned a webhook for a different ad account.');
  }
  return hook;
}

async function deleteHook(client: SnapchatClient, target: Target, integrationId: string) {
  try {
    parseWithServiceError(
      z.object({ request_status: success }),
      await client.deleteLeadWebhook(integrationId),
      'Snapchat did not confirm lead webhook deletion.'
    );
  } catch (error) {
    if (
      Number(getUpstreamErrorStatus(error)) !== 404 ||
      (await currentHook(client, target))?.integrationId === integrationId
    )
      throw error;
  }
}

function nextCursor(link: string | undefined, account: string, previous: string | undefined) {
  if (!link) return undefined;
  const parsed = URL.parse(link, 'https://adsapi.snapchat.com');
  if (
    !parsed ||
    parsed.origin !== 'https://adsapi.snapchat.com' ||
    parsed.pathname !== `/v1/adaccounts/${account}/lead_generation_forms` ||
    parsed.username ||
    parsed.password ||
    parsed.searchParams.getAll('cursor').length !== 1
  ) {
    throw snapchatServiceError('Snapchat returned an invalid lead form continuation.');
  }
  const next = parseWithServiceError(
    cursor,
    parsed.searchParams.get('cursor'),
    'Snapchat omitted the lead form cursor.'
  );
  if (next === previous) throw snapchatServiceError('Snapchat repeated a lead form cursor.');
  return next;
}

export const leadFormEvents = triggerGroup(spec, {
  key: 'lead_form_events',
  name: 'Snapchat Lead Form Events',
  description: 'Receives new submissions from eligible Snapchat Lead Generation forms.',
  eventSchema
})
  .webhook({
    autoRegistration: {
      webhookTargetList: async ctx => {
        const client = new SnapchatClient(ctx.auth.token);
        const page =
          ctx.input.pageToken == null
            ? null
            : parseWithServiceError(
                pageTokenSchema,
                ctx.input.pageToken,
                'Invalid Snapchat lead form discovery cursor.'
              );
        const { accounts, partial } = await adminAccounts(client);
        const adAccountId = page?.adAccountId ?? accounts[0];
        if (!adAccountId || !accounts.includes(adAccountId)) {
          return { targets: [], nextPageToken: null, isPartial: partial || page != null };
        }
        let forms: z.infer<typeof formsSchema> | undefined;
        try {
          forms = parseWithServiceError(
            formsSchema,
            await client.listLeadForms(adAccountId, page?.cursor),
            'Snapchat returned an invalid lead form listing.'
          );
        } catch (error) {
          if (!hasPermissionError(error)) throw error;
        }
        const continuation = nextCursor(forms?.paging?.next_link, adAccountId, page?.cursor);
        const nextAccount = continuation
          ? adAccountId
          : accounts[accounts.indexOf(adAccountId) + 1];
        const budget = (page?.budget ?? MAX_DISCOVERY_PAGES) - 1;
        const capped = Boolean(nextAccount && !budget);
        if (capped) ctx.warn({ reason: 'snapchat_lead_discovery_limit' });
        const seen = new Set<string>();
        return {
          targets: (forms?.lead_generation_forms ?? []).flatMap(
            ({ lead_generation_form: form }) => {
              if (form.ad_account_id !== adAccountId)
                throw snapchatServiceError(
                  'Snapchat returned a lead form for a different ad account.'
                );
              if (seen.has(form.id)) return [];
              seen.add(form.id);
              const target = { adAccountId, formId: form.id };
              return [
                {
                  webhookTargetIdentifier: identifier(target),
                  webhookTargetPayload: target,
                  targetOwnership: 'multi_user' as const,
                  name: form.name,
                  metadata: target
                }
              ];
            }
          ),
          nextPageToken:
            nextAccount && budget
              ? { adAccountId: nextAccount, cursor: continuation, budget }
              : null,
          isPartial: partial || capped
        };
      },
      webhookRegister: async ctx => {
        const target = parseWithServiceError(
          targetSchema,
          ctx.input.webhookTargetPayload,
          'Invalid Snapchat lead form target.'
        );
        if (identifier(target) !== ctx.input.webhookTargetIdentifier)
          throw snapchatServiceError('Invalid Snapchat lead form target identity.');
        const webhookUrl = parseWithServiceError(
          secureUrl,
          ctx.input.webhookUrl,
          'Snapchat requires an HTTPS callback URL.'
        );
        const client = new SnapchatClient(ctx.auth.token);
        await confirmTarget(client, target);
        const old = await currentHook(client, target);
        if (old) {
          if (old.genericWebhookHandlerInfo.webhookUrl !== webhookUrl)
            throw snapchatServiceError('This Snapchat form already has a lead webhook.');
          // Snap does not return the signing secret in the list. Replace only
          // a hook using this exact callback URL when retrying registration.
          await deleteHook(client, target, old.integrationId);
        }
        let result: z.infer<typeof createSchema> | undefined;
        try {
          result = parseWithServiceError(
            createSchema,
            await client.createLeadWebhook(target.formId, webhookUrl),
            'Snapchat returned an invalid created webhook.'
          );
          const created = result.webhookIntegrations[0].webhookIntegration;
          if (
            created.formId !== target.formId ||
            created.adAccountId !== target.adAccountId ||
            created.webhookUrl !== webhookUrl
          ) {
            throw snapchatServiceError(
              'Snapchat created a webhook with unexpected target details.'
            );
          }
          return {
            webhookRegistrationIdentifier: created.integrationId,
            webhookRegistrationPayload: {
              ...target,
              integrationId: created.integrationId,
              webhookUrl,
              hmacSecret: created.hmacSecret
            }
          };
        } catch (error) {
          // The POST may have succeeded despite a timeout or malformed response.
          const hook = await currentHook(client, target);
          const createdId = result?.webhookIntegrations[0].webhookIntegration.integrationId;
          if (
            hook &&
            (hook.genericWebhookHandlerInfo.webhookUrl === webhookUrl ||
              hook.integrationId === createdId)
          ) {
            await deleteHook(client, target, hook.integrationId);
          }
          throw error;
        }
      },
      webhookUnregister: async ctx => {
        const saved = parseWithServiceError(
          registrationSchema,
          ctx.input.webhookRegistrationPayload,
          'Invalid saved Snapchat lead webhook.'
        );
        const client = new SnapchatClient(ctx.auth.token);
        await confirmTarget(client, saved);
        const existing = await currentHook(client, saved);
        if (existing?.integrationId !== saved.integrationId) return;
        if (existing.genericWebhookHandlerInfo.webhookUrl !== saved.webhookUrl)
          throw snapchatServiceError('The Snapchat webhook callback URL changed.');
        await deleteHook(client, saved, saved.integrationId);
      }
    },
    process: async ctx => {
      const { request, webhookRegistrationPayload } = ctx.input;
      const skip = (reason: string, status: number, headers?: Record<string, string>) => {
        const code = `snapchat_webhook_${reason}`;
        ctx.warn({ reason: code });
        return skipWebhook(code, { status, headers });
      };
      const saved = registrationSchema.safeParse(webhookRegistrationPayload);
      if (!saved.success) return skip('registration_invalid', 500);
      if (request.method !== 'POST') return skip('method_invalid', 405, { Allow: 'POST' });
      const timestamp = request.headers.get('t');
      const signature = request.headers.get('signature');
      if (
        !timestamp ||
        !/^\d{10}$/.test(timestamp) ||
        !signature ||
        !/^[a-f0-9]{64}$/.test(signature)
      )
        return skip('signature_invalid', 401);
      const difference = Math.abs(Date.now() - Number(timestamp) * 1000);
      if (difference > 300_000) return skip('timestamp_outside_window', 401);
      const rawBody = new Uint8Array(await request.arrayBuffer());
      const signedBody = Buffer.concat([Buffer.from(`${timestamp}.`), rawBody]);
      if (
        !verifyHmacSignature({
          secret: saved.data.hmacSecret,
          payload: signedBody,
          signature,
          digest: 'hex'
        })
      )
        return skip('signature_invalid', 401);
      let raw: unknown;
      try {
        raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBody));
      } catch {
        return skip('json_invalid', 400);
      }
      if (testDeliverySchema.safeParse(raw).success) {
        return { events: [], response: { status: 200, body: '' } };
      }
      const parsed = deliverySchema.safeParse(raw);
      if (!parsed.success) return skip('payload_invalid', 400);
      const lead = parsed.data;
      if (lead.ad_account_id !== saved.data.adAccountId || lead.form_id !== saved.data.formId)
        return skip('target_mismatch', 403);
      return {
        events: [
          {
            idempotencyKey: `${lead.ad_account_id}:${lead.form_id}:${lead.lead_id}`,
            matchers: [], // Automatic routing uses the verified form subscription.
            payload: {
              type: 'lead.submitted',
              adAccountId: lead.ad_account_id,
              formId: lead.form_id,
              leadId: lead.lead_id,
              campaignId: lead.campaign_id,
              adId: lead.ad_id,
              adSquadId: lead.ad_squad_id,
              submittedAt: new Date(Number(lead.create_time)).toISOString(),
              preference: lead.lead_preferred_status,
              answers: answers.parse(lead)
            }
          }
        ],
        response: { status: 200, body: '' }
      };
    }
  })
  .routingMatchers(async () => []) // Automatic routing uses the verified form subscription.
  .build();

export const leadSubmitted = SlateTrigger.create(spec, {
  key: 'lead_submitted',
  name: 'Snapchat Lead Submitted',
  description: 'Runs when someone submits an eligible Snapchat Lead Generation form.'
})
  .triggerGroup(leadFormEvents)
  .scopes(allOf('snapchat-marketing-api'))
  .input(eventSchema)
  .output(outputSchema)
  .eventAttributes(['adAccountId', 'formId', 'leadId', 'campaignId'])
  .matches(payload => eventSchema.safeParse(payload).success)
  .map(async ({ input: { type, ...output } }) => ({ type, id: output.leadId, output }))
  .build();
