import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let getBusinessTool = SlateTool.create(spec, {
  name: 'Get Business Info',
  key: 'get_business_info',
  description: `Retrieve the Heyy account behind your API key: its ID, name, and creation and update times. Heyy no longer provides a business email, phone number, or address, so those fields are always null.`,
  tags: {
    readOnly: true
  }
})
  .input(z.object({}))
  .output(
    z.object({
      businessId: z.string().describe('Workspace ID of the business'),
      name: z.string().describe('Name of the business workspace'),
      email: z
        .string()
        .nullable()
        .optional()
        .describe('Always null; Heyy no longer provides the business email address'),
      phoneNumber: z
        .string()
        .nullable()
        .optional()
        .describe('Always null; Heyy no longer provides the business phone number'),
      address: z
        .string()
        .nullable()
        .optional()
        .describe('Always null; Heyy no longer provides the business address'),
      createdAt: z.string().optional().describe('When the business was created'),
      updatedAt: z.string().optional().describe('When the business was last updated')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let workspace = await client.getWorkspace();

    return {
      output: {
        businessId: workspace.id,
        name: workspace.name,
        email: null,
        phoneNumber: null,
        address: null,
        createdAt: workspace.createdAt,
        updatedAt: workspace.updatedAt
      },
      message: `Retrieved business info for **${workspace.name}**.`
    };
  })
  .build();
