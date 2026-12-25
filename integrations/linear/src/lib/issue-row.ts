import { z } from 'zod';

/** An issue as every list and every writing tool returns it. */
export let issueRowSchema = z.object({
  issueId: z.string().describe('Unique ID of the issue'),
  identifier: z.string().describe('Human-readable identifier like ENG-123'),
  number: z.number().describe('Number of the issue within its team'),
  title: z.string().describe('Title of the issue'),
  description: z
    .string()
    .nullable()
    .optional()
    .describe('Markdown description; left out when it was not asked for'),
  priority: z.number().describe('Priority level (0=None, 1=Urgent, 2=High, 3=Medium, 4=Low)'),
  priorityLabel: z.string().describe('Human-readable priority label'),
  estimate: z.number().nullable().describe('Estimate points'),
  dueDate: z.string().nullable().describe('Due date'),
  url: z.string().describe('URL to the issue in Linear'),
  teamId: z.string().describe('Team ID'),
  teamName: z.string().describe('Team name'),
  stateId: z.string().describe('Workflow state ID'),
  stateName: z.string().describe('Workflow state name'),
  stateType: z
    .string()
    .describe(
      'Workflow state type (triage, backlog, unstarted, started, completed, canceled, duplicate)'
    ),
  stateColor: z.string().nullable().describe('Workflow state color'),
  assigneeId: z.string().nullable().describe('Assignee user ID'),
  assigneeName: z.string().nullable().describe('Assignee name'),
  assigneeAvatarUrl: z.string().nullable().describe('Assignee avatar image URL'),
  creatorId: z.string().nullable().describe('Creator user ID'),
  creatorName: z.string().nullable().describe('Creator name'),
  delegateId: z.string().nullable().describe('User ID of the agent working on the issue'),
  delegateName: z.string().nullable().describe('Name of the agent working on the issue'),
  delegateAvatarUrl: z.string().nullable().describe('Avatar image URL of that agent'),
  projectId: z.string().nullable().describe('Associated project ID'),
  projectName: z.string().nullable().describe('Associated project name'),
  milestoneId: z.string().nullable().describe('Project milestone ID'),
  milestoneName: z.string().nullable().describe('Project milestone name'),
  cycleId: z.string().nullable().describe('Cycle ID'),
  cycleName: z.string().nullable().describe('Cycle name, if it has one'),
  cycleNumber: z.number().nullable().describe('Cycle number within the team'),
  parentId: z.string().nullable().describe('Parent issue ID'),
  parentIdentifier: z.string().nullable().describe('Parent issue identifier'),
  labels: z
    .array(
      z.object({
        labelId: z.string(),
        name: z.string(),
        color: z.string()
      })
    )
    .describe('Labels attached to the issue'),
  subIssueCount: z
    .number()
    .nullable()
    .describe('Number of sub-issues, without archived ones; null when not counted'),
  subIssueDoneCount: z
    .number()
    .nullable()
    .describe('How many of them are completed, canceled or duplicates; null when not counted'),
  commentCount: z
    .number()
    .nullable()
    .describe(
      'Number of comments and replies, without those on the description text; null when not counted'
    ),
  sortOrder: z.number().describe('Position in manually sorted lists, lower first'),
  createdAt: z.string().describe('Creation timestamp'),
  updatedAt: z.string().describe('Last update timestamp'),
  startedAt: z.string().nullable().describe('When work started'),
  completedAt: z.string().nullable().describe('When the issue was completed'),
  canceledAt: z.string().nullable().describe('When the issue was canceled'),
  archivedAt: z.string().nullable().describe('When the issue was archived or trashed'),
  trashed: z.boolean().describe('Whether the issue is in the trash')
});

/** For the tools which always return the description. */
export let issueSchema = issueRowSchema.extend({
  description: z.string().nullable().describe('Markdown description')
});

export type IssueRow = z.infer<typeof issueRowSchema>;

let doneTypes = ['completed', 'canceled', 'duplicate'];

export let isDone = (issue: any) => doneTypes.includes(issue?.state?.type);

export let mapIssueRow = (issue: any): IssueRow => ({
  issueId: issue.id,
  identifier: issue.identifier,
  number: issue.number ?? 0,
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
  stateType: issue.state?.type || '',
  stateColor: issue.state?.color || null,
  assigneeId: issue.assignee?.id || null,
  assigneeName: issue.assignee?.displayName || issue.assignee?.name || null,
  assigneeAvatarUrl: issue.assignee?.avatarUrl || null,
  creatorId: issue.creator?.id || null,
  creatorName: issue.creator?.name || null,
  delegateId: issue.delegate?.id || null,
  delegateName: issue.delegate?.displayName || issue.delegate?.name || null,
  delegateAvatarUrl: issue.delegate?.avatarUrl || null,
  projectId: issue.project?.id || null,
  projectName: issue.project?.name || null,
  milestoneId: issue.projectMilestone?.id || null,
  milestoneName: issue.projectMilestone?.name || null,
  cycleId: issue.cycle?.id || null,
  cycleName: issue.cycle?.name || null,
  cycleNumber: issue.cycle?.number ?? null,
  parentId: issue.parent?.id || null,
  parentIdentifier: issue.parent?.identifier || null,
  labels: (issue.labels?.nodes || []).map((l: any) => ({
    labelId: l.id,
    name: l.name,
    color: l.color
  })),
  subIssueCount: issue.counts?.subIssues ?? null,
  subIssueDoneCount: issue.counts?.subIssuesDone ?? null,
  commentCount: issue.counts?.comments ?? null,
  sortOrder: issue.sortOrder ?? 0,
  createdAt: issue.createdAt,
  updatedAt: issue.updatedAt,
  startedAt: issue.startedAt || null,
  completedAt: issue.completedAt || null,
  canceledAt: issue.canceledAt || null,
  archivedAt: issue.archivedAt || null,
  trashed: issue.trashed ?? false
});

export let mapIssue = (issue: any): z.infer<typeof issueSchema> => ({
  ...mapIssueRow(issue),
  description: issue.description || null
});
