import { goneError, ServiceError } from '@lowerdeck/error';
import { SlateTool } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';

const researchMigration =
  'Use Web Search with searchType "deep" for new searches, or Exa Agent for new asynchronous research.';

async function rejectRetiredResearch(): Promise<never> {
  throw new ServiceError(
    goneError({
      message: `Exa retired its Research API. Legacy research tasks are unavailable. ${researchMigration} See https://exa.ai/docs/reference/deprecations#research-api.`
    })
  );
}

export let createResearchTool = SlateTool.create(spec, {
  name: 'Create Research',
  key: 'create_research',
  description: `DEPRECATED — Exa retired Research task creation. ${researchMigration}`,
  instructions: [researchMigration],
  tags: {
    deprecated: true,
    readOnly: false
  }
})
  .input(
    z.object({
      instructions: z.string().max(4096).describe('Instructions for what to research'),
      model: z
        .enum(['exa-research-fast', 'exa-research', 'exa-research-pro'])
        .optional()
        .describe('Research model to use (default: exa-research-fast)'),
      outputSchema: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('JSON Schema for structured output format')
    })
  )
  .output(
    z.object({
      researchId: z.string().describe('Unique research task identifier for polling'),
      status: z
        .string()
        .describe('Current status: pending, running, completed, failed, or canceled'),
      createdAt: z.number().describe('Creation timestamp in milliseconds')
    })
  )
  .handleInvocation(rejectRetiredResearch)
  .build();

export let getResearchTool = SlateTool.create(spec, {
  name: 'Get Research Status',
  key: 'get_research_status',
  description: `DEPRECATED — Exa retired Research task status and result retrieval. ${researchMigration}`,
  instructions: [researchMigration],
  tags: {
    deprecated: true,
    readOnly: true
  }
})
  .input(
    z.object({
      researchId: z.string().describe('The research task ID returned by Create Research')
    })
  )
  .output(
    z.object({
      researchId: z.string().describe('Research task identifier'),
      status: z
        .string()
        .describe('Current status: pending, running, completed, failed, or canceled'),
      content: z
        .string()
        .optional()
        .describe('Research output content (available when completed)'),
      parsedOutput: z
        .record(z.string(), z.unknown())
        .optional()
        .describe('Structured output if an output schema was provided'),
      error: z.string().optional().describe('Error message if the task failed'),
      costTotal: z.number().optional().describe('Total cost in USD'),
      finishedAt: z.number().optional().describe('Completion timestamp in milliseconds')
    })
  )
  .handleInvocation(rejectRetiredResearch)
  .build();
