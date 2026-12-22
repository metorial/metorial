import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { companyFields } from '../lib/companies';
import { spec } from '../spec';

export let getCompany = SlateTool.create(spec, {
  name: 'Get Company',
  key: 'get_company',
  description: `Retrieve detailed information about a specific company, including domains, size, revenue, tier, and status. Use list_upvotes for upvotes.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      companyId: z.string().describe('ID of the company to retrieve')
    })
  )
  .output(
    z.object({
      companyId: z.string().describe('Unique ID of the company'),
      name: z.string().describe('Company name'),
      domains: z.array(z.string()).describe('Associated domains'),
      autoAdd: z
        .boolean()
        .nullable()
        .describe('No longer returned by Productlane; always null'),
      size: z.number().nullable().describe('Employee count'),
      revenue: z.number().nullable().describe('Company revenue'),
      tierId: z.string().nullable().describe('Tier ID'),
      tierName: z.string().nullable().describe('Tier name'),
      statusId: z.string().nullable().describe('Status ID'),
      statusName: z.string().nullable().describe('Status name'),
      statusColor: z.string().nullable().describe('No longer returned; always null'),
      externalIds: z.array(z.string()).describe('External IDs'),
      workspaceId: z.string().describe('Workspace ID'),
      createdAt: z.string().describe('Creation timestamp'),
      updatedAt: z.string().describe('Last updated timestamp'),
      upvotes: z
        .any()
        .optional()
        .describe('No longer returned by Productlane. Use list_upvotes.')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let workspaceId = await client.workspaceId();
    let c = await client.getCompany(ctx.input.companyId);

    return {
      output: companyFields(c, workspaceId),
      message: `Retrieved company **${c.name}** (${c.id}).`
    };
  })
  .build();
