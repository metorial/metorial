import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { rejectUnsupported, unsupportedInput } from '../lib/companies';
import { spec } from '../spec';

export let updateCompany = SlateTool.create(spec, {
  name: 'Update Company',
  key: 'update_company',
  description: `Update an existing company's details. You can modify the name, domains, size, revenue, tier, and status. Only provided fields will be updated.`
})
  .input(
    z.object({
      companyId: z.string().describe('ID of the company to update'),
      name: z.string().optional().describe('New company name'),
      domains: z.array(z.string()).optional().describe('Updated domain names'),
      autoAdd: unsupportedInput(z.boolean().optional()),
      externalIds: z.array(z.string()).optional().describe('Updated external IDs'),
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
      companyId: z.string().describe('ID of the updated company'),
      name: z.string().describe('Company name'),
      updatedAt: z.string().describe('Last updated timestamp')
    })
  )
  .handleInvocation(async ctx => {
    rejectUnsupported(ctx.input, ['autoAdd', 'tierName', 'statusName', 'statusColor']);
    let client = new Client({ token: ctx.auth.token });
    let result = await client.updateCompany(ctx.input.companyId, {
      name: ctx.input.name,
      domains: ctx.input.domains,
      external_ids: ctx.input.externalIds,
      size: ctx.input.size,
      revenue: ctx.input.revenue,
      tier_id: ctx.input.tierId,
      status_id: ctx.input.statusId
    });

    return {
      output: {
        companyId: result.id,
        name: result.name,
        updatedAt: result.updated_at
      },
      message: `Updated company **${result.name}** (${result.id}).`
    };
  })
  .build();
