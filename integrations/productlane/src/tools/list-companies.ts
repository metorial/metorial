import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { companyFields } from '../lib/companies';
import { nextCursorOutput, pageInput, pageParams, pageResult } from '../lib/pagination';
import { spec } from '../spec';

let companySchema = z.object({
  companyId: z.string().describe('Unique ID of the company'),
  name: z.string().describe('Company name'),
  domains: z.array(z.string()).describe('Associated domains'),
  autoAdd: z.boolean().nullable().describe('No longer returned; always null'),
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
  updatedAt: z.string().describe('Last updated timestamp')
});

export let listCompanies = SlateTool.create(spec, {
  name: 'List Companies',
  key: 'list_companies',
  description: `List companies in your Productlane workspace. Supports filtering by domain or name, and cursor pagination.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      domain: z.string().optional().describe('Filter companies by domain'),
      name: z.string().optional().describe('Filter companies by name'),
      ...pageInput
    })
  )
  .output(
    z.object({
      companies: z.array(companySchema).describe('List of companies'),
      hasMore: z.boolean().describe('Whether more results are available'),
      count: z.number().describe('Number of companies on this page'),
      nextCursor: nextCursorOutput
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let params = {
      ...pageParams(ctx.input),
      domain: ctx.input.domain,
      name_contains: ctx.input.name
    };
    let workspaceId = await client.workspaceId();
    let result = await client.listCompanies(params);
    let companies = result.data.map((c: any) => companyFields(c, workspaceId));

    return {
      output: { companies, count: companies.length, ...pageResult(result) },
      message: `Found **${companies.length}** companies.${result.page.has_more ? ' More results are available.' : ''}`
    };
  })
  .build();
