import { SlateTool } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

export let listMessageTemplatesTool = SlateTool.create(spec, {
  name: 'List Message Templates',
  key: 'list_message_templates',
  description: `List all available WhatsApp message templates. Templates are Meta-approved message formats required for initiating WhatsApp conversations. Returns template IDs, names, approval statuses, categories, languages, content, and variable names. Use template IDs when sending template messages.`,
  tags: {
    readOnly: true
  }
})
  .input(z.object({}))
  .output(
    z.object({
      templates: z
        .array(
          z.object({
            templateId: z.string().describe('Unique identifier of the template'),
            name: z.string().describe('Template name'),
            status: z
              .string()
              .describe('Approval status, such as approved, pending, or rejected'),
            channelId: z.string().optional().describe('Channel the template belongs to'),
            messageContent: z
              .record(z.string(), z.unknown())
              .optional()
              .describe('Template header, body, footer, media, and buttons'),
            variables: z
              .array(z.string())
              .optional()
              .describe('Variable names the template expects'),
            category: z.string().nullable().optional().describe('Template category'),
            language: z.string().nullable().optional().describe('Template language'),
            components: z
              .array(z.any())
              .optional()
              .describe('Not provided; use messageContent'),
            createdAt: z.string().optional().describe('When the template was created'),
            updatedAt: z.string().optional().describe('When the template was last updated')
          })
        )
        .describe('List of message templates')
    })
  )
  .handleInvocation(async ctx => {
    let client = new Client({ token: ctx.auth.token });
    let templates = (await client.listMessageTemplates()).map(t => ({
      templateId: t.id,
      name: t.name,
      status: t.vendorDetails?.status ?? t.status,
      category: t.vendorDetails?.category ?? null,
      language: t.vendorDetails?.language ?? null,
      channelId: t.channelId,
      messageContent: t.messageContent,
      variables: t.variables,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt
    }));

    return {
      output: { templates },
      message: `Found **${templates.length}** message template(s).`
    };
  })
  .build();
