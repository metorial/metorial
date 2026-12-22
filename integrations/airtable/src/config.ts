import { SlateConfig } from 'slates';
import { z } from 'zod';

export let config = SlateConfig.create(
  z.object({
    baseId: z
      .string()
      .optional()
      .describe(
        'Legacy Airtable base setting. Tools use the base you select for each action, and event subscriptions discover eligible bases automatically.'
      )
  })
);
