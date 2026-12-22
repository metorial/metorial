import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

let blockOutputSchema = z.object({
  blockId: z.string(),
  pageId: z.string(),
  name: z.string(),
  content: z.any().nullable(),
  kind: z.string().nullable(),
  isComponent: z.boolean(),
  componentBlockId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string()
});

export let listBlocks = SlateTool.create(spec, {
  name: 'List Blocks',
  key: 'list_blocks',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      pageId: z.string().describe('ID of the page to list blocks for')
    })
  )
  .output(
    z.object({
      blocks: z.array(blockOutputSchema)
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let createBlock = SlateTool.create(spec, {
  name: 'Create Block',
  key: 'create_block',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      pageId: z.string().describe('ID of the page to add the block to'),
      name: z.string().describe('Name of the block'),
      kind: z.string().nullable().describe('Type/kind of block (e.g., text, image, form)'),
      content: z.any().optional().describe('Block content configuration'),
      isComponent: z
        .boolean()
        .optional()
        .describe('Whether this block is a reusable component'),
      componentBlockId: z
        .string()
        .nullable()
        .optional()
        .describe('ID of the parent component block if this is an instance')
    })
  )
  .output(blockOutputSchema)
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let updateBlock = SlateTool.create(spec, {
  name: 'Update Block',
  key: 'update_block',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { deprecated: true }
})
  .input(
    z.object({
      blockId: z.string().describe('ID of the block to update'),
      name: z.string().optional().describe('New name for the block'),
      content: z.any().optional().describe('New content configuration'),
      kind: z.string().nullable().optional().describe('New block kind/type')
    })
  )
  .output(blockOutputSchema)
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let deleteBlock = SlateTool.create(spec, {
  name: 'Delete Block',
  key: 'delete_block',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { destructive: true, deprecated: true }
})
  .input(
    z.object({
      blockId: z.string().describe('ID of the block to delete')
    })
  )
  .output(
    z.object({
      success: z.boolean()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
