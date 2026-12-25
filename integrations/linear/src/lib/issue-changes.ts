import { z } from 'zod';
import { linearServiceError } from './errors';

let clearable = (description: string) =>
  z.string().nullable().optional().describe(description);

/** What can be set on one issue or on many at once. */
export let issueChangeInputs = {
  priority: z
    .number()
    .optional()
    .describe('Priority level (0=None, 1=Urgent, 2=High, 3=Medium, 4=Low)'),
  assigneeId: clearable('New assignee user ID; null or an empty string unassigns'),
  delegateId: clearable(
    'User ID of the agent to hand the issue to, which can start its work, or null to take it back'
  ),
  stateId: z.string().optional().describe('New workflow state ID'),
  labelIds: z.array(z.string()).optional().describe('Replace all labels with these label IDs'),
  addLabelIds: z
    .array(z.string())
    .optional()
    .describe('Add these labels and keep the others. Not together with labelIds.'),
  removeLabelIds: z
    .array(z.string())
    .optional()
    .describe('Remove these labels and keep the others. Not together with labelIds.'),
  estimate: z.number().nullable().optional().describe('New estimate points or null to clear'),
  dueDate: clearable('New due date (YYYY-MM-DD) or null to clear'),
  projectId: clearable('New project ID or null to remove from project'),
  milestoneId: clearable("ID of a milestone in the issue's project or null to remove it"),
  cycleId: clearable('New cycle ID or null to remove from cycle'),
  parentId: clearable('New parent issue ID or null to remove parent'),
  teamId: z.string().optional().describe('Move issue to a different team')
};

type IssueChanges = z.infer<z.ZodObject<typeof issueChangeInputs>> & {
  title?: string;
  description?: string;
  sortOrder?: number;
};

/** Linear's `IssueUpdateInput`. Fields that were not given stay out and unchanged. */
export let buildIssueUpdate = (changes: IssueChanges): Record<string, any> => {
  if (changes.labelIds && (changes.addLabelIds || changes.removeLabelIds)) {
    throw linearServiceError(
      'Use either labelIds to replace all labels, or addLabelIds and removeLabelIds.'
    );
  }

  let update = {
    title: changes.title,
    description: changes.description,
    priority: changes.priority,
    assigneeId: changes.assigneeId === '' ? null : changes.assigneeId,
    delegateId: changes.delegateId,
    stateId: changes.stateId,
    labelIds: changes.labelIds,
    addedLabelIds: changes.addLabelIds,
    removedLabelIds: changes.removeLabelIds,
    estimate: changes.estimate,
    dueDate: changes.dueDate,
    projectId: changes.projectId,
    projectMilestoneId: changes.milestoneId,
    cycleId: changes.cycleId,
    parentId: changes.parentId,
    teamId: changes.teamId,
    sortOrder: changes.sortOrder
  };
  return Object.fromEntries(Object.entries(update).filter(([, value]) => value !== undefined));
};
