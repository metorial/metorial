import { z } from 'zod';

let text = z.string();
let textOrNull = z.string().nullable();
let detail = z.string().nullable().optional();

/**
 * An issue as every tool returns it. The rows of a list are many and their readers often pay
 * by length, so everything beyond the basics is there only when asked for with `detailed`.
 */
export let issueRowSchema = z.object({
  issueId: text,
  identifier: text.describe('Like ENG-123'),
  title: text,
  description: textOrNull.optional().describe('Markdown'),
  priority: z.number().describe('0=None, 1=Urgent, 2=High, 3=Medium, 4=Low'),
  priorityLabel: text,
  estimate: z.number().nullable(),
  dueDate: textOrNull,
  url: text,
  teamId: text,
  teamName: text,
  stateId: text,
  stateName: text,
  assigneeId: textOrNull,
  assigneeName: textOrNull,
  projectId: textOrNull,
  projectName: textOrNull,
  labels: z.array(z.object({ labelId: text, name: text, color: text })),
  createdAt: text,
  updatedAt: text,

  number: z.number().optional(),
  stateType: text.optional(),
  stateColor: detail,
  assigneeAvatarUrl: detail,
  creatorId: detail,
  creatorName: detail,
  delegateId: detail.describe('Agent working on the issue'),
  delegateName: detail,
  delegateAvatarUrl: detail,
  milestoneId: detail,
  milestoneName: detail,
  cycleId: detail,
  cycleName: detail,
  cycleNumber: z.number().nullable().optional(),
  parentId: detail,
  parentIdentifier: detail,
  sortOrder: z.number().optional().describe('Position in manual order, lower first'),
  startedAt: detail,
  completedAt: detail,
  canceledAt: detail,
  archivedAt: detail.describe('Also set when trashed'),
  trashed: z.boolean().optional()
});

/** For the tools which always return the description. */
export let issueSchema = issueRowSchema.extend({
  description: textOrNull.describe('Markdown')
});

/** For the lists which can count. */
export let countedIssueRowSchema = issueRowSchema.extend({
  subIssueCount: z.number().optional().describe('Without archived ones'),
  subIssueDoneCount: z.number().optional().describe('Completed, canceled or duplicate'),
  commentCount: z.number().optional().describe('With replies, without inline comments')
});

export let detailedInput = (byDefault = false) =>
  z
    .boolean()
    .optional()
    .describe(
      `Also return number, state type and color, avatars, creator, delegate, milestone, cycle, parent, manual order and more times (default: ${byDefault})`
    );

export let includeCountsInput = z
  .boolean()
  .optional()
  .describe(
    'Also count sub-issues and comments, with 1 to 4 more requests (default: false). A count that could not be made is missing.'
  );

export type IssueRow = z.infer<typeof countedIssueRowSchema>;

let doneTypes = ['completed', 'canceled', 'duplicate'];

export let isDone = (issue: any) => doneTypes.includes(issue?.state?.type);

export let mapIssueRow = (issue: any, detailed = false): IssueRow => ({
  issueId: issue.id,
  identifier: issue.identifier,
  title: issue.title,
  // Linear answers null for "no description"; the key is missing when it wasn't asked for.
  ...('description' in issue ? { description: issue.description || null } : {}),
  priority: issue.priority ?? 0,
  priorityLabel: issue.priorityLabel || 'No priority',
  estimate: issue.estimate ?? null,
  dueDate: issue.dueDate || null,
  url: issue.url,
  teamId: issue.team?.id || '',
  teamName: issue.team?.name || '',
  stateId: issue.state?.id || '',
  stateName: issue.state?.name || '',
  assigneeId: issue.assignee?.id || null,
  assigneeName: issue.assignee?.displayName || issue.assignee?.name || null,
  projectId: issue.project?.id || null,
  projectName: issue.project?.name || null,
  labels: (issue.labels?.nodes || []).map((l: any) => ({
    labelId: l.id,
    name: l.name,
    color: l.color
  })),
  createdAt: issue.createdAt,
  updatedAt: issue.updatedAt,
  ...(detailed ? mapIssueDetails(issue) : {}),
  ...issue.counts
});

let mapIssueDetails = (issue: any) => ({
  number: issue.number ?? 0,
  stateType: issue.state?.type || '',
  stateColor: issue.state?.color || null,
  assigneeAvatarUrl: issue.assignee?.avatarUrl || null,
  creatorId: issue.creator?.id || null,
  creatorName: issue.creator?.name || null,
  delegateId: issue.delegate?.id || null,
  delegateName: issue.delegate?.displayName || issue.delegate?.name || null,
  delegateAvatarUrl: issue.delegate?.avatarUrl || null,
  milestoneId: issue.projectMilestone?.id || null,
  milestoneName: issue.projectMilestone?.name || null,
  cycleId: issue.cycle?.id || null,
  cycleName: issue.cycle?.name || null,
  cycleNumber: issue.cycle?.number ?? null,
  parentId: issue.parent?.id || null,
  parentIdentifier: issue.parent?.identifier || null,
  sortOrder: issue.sortOrder ?? 0,
  startedAt: issue.startedAt || null,
  completedAt: issue.completedAt || null,
  canceledAt: issue.canceledAt || null,
  archivedAt: issue.archivedAt || null,
  trashed: issue.trashed ?? false
});

export let mapIssue = (issue: any, detailed = false): z.infer<typeof issueSchema> => ({
  ...mapIssueRow(issue, detailed),
  description: issue.description || null
});
