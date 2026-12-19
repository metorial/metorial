import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { ManagementClient } from '../lib/client';
import { environmentIdInput } from '../lib/schemas';
import { spec } from '../spec';

export let manageWorkflow = SlateTool.create(spec, {
  name: 'Manage Workflow',
  key: 'manage_workflow',
  description: `Manages the workflow state of a content item's language variant. Supports publishing, unpublishing, scheduling, creating new versions, changing workflow steps, and cancelling scheduled operations.`,
  instructions: [
    'Use action "publish" to immediately publish a variant, or provide scheduledTo for scheduled publishing.',
    'Use action "unpublish" to unpublish and archive, or provide scheduledTo for scheduled unpublishing.',
    'Use action "create_new_version" to create a new draft from a published variant.',
    'Use action "change_step" with workflowStepId from list_workflows. Optional workflowId selects the workflow; otherwise the current workflow is retrieved from the variant.',
    'Use action "cancel_scheduled_publish" or "cancel_scheduled_unpublish" to cancel scheduled operations.'
  ],
  tags: {
    destructive: true
  }
})
  .input(
    z.object({
      environmentId: environmentIdInput,
      itemIdentifier: z
        .string()
        .describe('The ID, codename, or external ID of the content item'),
      itemIdentifierType: z
        .enum(['id', 'codename', 'external_id'])
        .default('id')
        .describe('Type of item identifier'),
      languageCodename: z.string().describe('Codename of the language variant'),
      action: z
        .enum([
          'publish',
          'unpublish',
          'create_new_version',
          'change_step',
          'cancel_scheduled_publish',
          'cancel_scheduled_unpublish'
        ])
        .describe('The workflow action to perform'),
      scheduledTo: z
        .string()
        .optional()
        .describe(
          'ISO 8601 datetime for scheduled publish/unpublish (e.g., "2024-06-15T12:00:00+00:00")'
        ),
      workflowStepId: z
        .string()
        .optional()
        .describe(
          'Target workflow step ID from list_workflows (required for "change_step" action)'
        ),
      workflowId: z
        .string()
        .optional()
        .describe(
          'Workflow ID from list_workflows for change_step. Omit to use the variant current workflow; supplying it avoids the extra read request.'
        )
    })
  )
  .output(
    z.object({
      success: z.boolean().describe('Whether the workflow action was successful'),
      action: z.string().describe('The action that was performed')
    })
  )
  .handleInvocation(async ctx => {
    let client = new ManagementClient({
      token: ctx.auth.token,
      environmentId: ctx.input.environmentId ?? ctx.config.environmentId
    });

    let {
      itemIdentifier,
      itemIdentifierType,
      languageCodename,
      action,
      scheduledTo,
      workflowStepId,
      workflowId
    } = ctx.input;

    if (scheduledTo !== undefined) {
      if (action !== 'publish' && action !== 'unpublish') {
        throw createApiServiceError('scheduledTo is only supported for publish or unpublish.');
      }
      if (!z.iso.datetime({ offset: true }).safeParse(scheduledTo).success) {
        throw createApiServiceError(
          'scheduledTo must be an ISO 8601 datetime with a UTC or numeric timezone offset.'
        );
      }
    }

    switch (action) {
      case 'publish':
        await client.publishVariant(
          itemIdentifier,
          itemIdentifierType,
          languageCodename,
          scheduledTo
        );
        break;
      case 'unpublish':
        await client.unpublishAndArchiveVariant(
          itemIdentifier,
          itemIdentifierType,
          languageCodename,
          scheduledTo
        );
        break;
      case 'create_new_version':
        await client.createNewVersion(itemIdentifier, itemIdentifierType, languageCodename);
        break;
      case 'change_step':
        if (!workflowStepId?.trim()) {
          throw createApiServiceError(
            'workflowStepId from list_workflows is required for the "change_step" action.'
          );
        }
        await client.changeWorkflowStep(
          itemIdentifier,
          itemIdentifierType,
          languageCodename,
          workflowStepId,
          workflowId
        );
        break;
      case 'cancel_scheduled_publish':
        await client.cancelScheduledPublish(
          itemIdentifier,
          itemIdentifierType,
          languageCodename
        );
        break;
      case 'cancel_scheduled_unpublish':
        await client.cancelScheduledUnpublish(
          itemIdentifier,
          itemIdentifierType,
          languageCodename
        );
        break;
    }

    let actionDescription = action.replace(/_/g, ' ');
    if (scheduledTo && (action === 'publish' || action === 'unpublish')) {
      actionDescription = `scheduled ${actionDescription} for ${scheduledTo}`;
    }

    return {
      output: { success: true, action },
      message: `Successfully performed **${actionDescription}** on item \`${itemIdentifier}\` (language: \`${languageCodename}\`).`
    };
  })
  .build();
