import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { rejectUnsupported, unsupportedInput } from '../lib/companies';
import { spec } from '../spec';

export let createCompany = SlateTool.create(spec, {
  name: 'Create Company',
  key: 'create_company',
  description: `Create a new company in Productlane. Companies represent organizations whose contacts provide feedback. You can set domains, revenue, size, external IDs, and Linear status and tier IDs.`
})
  .input(
    z.object({
      name: z.string().describe('Company name'),
      domain: z
        .string()
        .min(1)
        .max(253)
        .optional()
        .describe('Company domain (e.g. example.com); added to domains'),
      segments: unsupportedInput(z.array(z.string()).optional()),
      domains: z
        .array(z.string())
        .optional()
        .describe('Associated domain names (e.g. ["example.com"])'),
      autoAdd: unsupportedInput(z.boolean().optional()),
      externalIds: z.array(z.string()).optional().describe('External IDs from other systems'),
      size: z.number().int().nonnegative().nullable().optional().describe('Employee count'),
      revenue: z
        .number()
        .int()
        .nonnegative()
        .nullable()
        .optional()
        .describe('Company revenue'),
      tierId: z.string().nullable().optional().describe('Tier ID'),
      tierName: unsupportedInput(z.string().nullable().optional(), 'Use tierId.'),
      statusId: z.string().nullable().optional().describe('Status ID'),
      statusName: unsupportedInput(z.string().nullable().optional(), 'Use statusId.'),
      statusColor: unsupportedInput(z.string().nullable().optional())
    })
  )
  .output(
    z.object({
      companyId: z.string().describe('ID of the created company'),
      name: z.string().describe('Company name'),
      createdAt: z.string().describe('Creation timestamp')
    })
  )
  .handleInvocation(async ctx => {
    rejectUnsupported(ctx.input, [
      'segments',
      'autoAdd',
      'tierName',
      'statusName',
      'statusColor'
    ]);
    let { domain, domains, externalIds } = ctx.input;
    let client = new Client({ token: ctx.auth.token });
    let result = await client.createCompany({
      name: ctx.input.name,
      domains: domain ? [...new Set([domain, ...(domains ?? [])])] : domains,
      external_ids: externalIds,
      size: ctx.input.size ?? undefined,
      revenue: ctx.input.revenue ?? undefined,
      tier_id: ctx.input.tierId ?? undefined,
      status_id: ctx.input.statusId ?? undefined
    });

    return {
      output: {
        companyId: result.id,
        name: result.name,
        createdAt: result.created_at
      },
      message: `Created company **${result.name}** (${result.id}).`
    };
  })
  .build();
