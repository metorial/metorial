import { z } from 'zod';

let stateTypes = [
  'triage',
  'backlog',
  'unstarted',
  'started',
  'completed',
  'canceled',
  'duplicate'
] as const;

let ids = (what: string) =>
  z.array(z.string()).optional().describe(`Only issues with one of these ${what}`);

export let issueFilterInputs = {
  teamIds: ids('team IDs'),
  assigneeIds: ids('assignee user IDs'),
  unassigned: z
    .boolean()
    .optional()
    .describe('Only issues without an assignee; with assigneeIds, those as well'),
  projectIds: ids('project IDs'),
  cycleIds: ids('cycle IDs'),
  stateIds: ids('workflow state IDs'),
  stateTypes: z
    .array(z.enum(stateTypes))
    .optional()
    .describe('Only issues in a workflow state of one of these types'),
  labelIds: ids('label IDs'),
  priorities: z
    .array(z.number().int().min(0).max(4))
    .optional()
    .describe(
      'Only issues with one of these priorities (0=None, 1=Urgent, 2=High, 3=Medium, 4=Low)'
    ),
  dueAfter: z
    .string()
    .optional()
    .describe('Only issues due on or after this day (YYYY-MM-DD)'),
  dueBefore: z
    .string()
    .optional()
    .describe('Only issues due on or before this day (YYYY-MM-DD)'),
  text: z
    .string()
    .optional()
    .describe('Only issues with this text in the title or description, ignoring case')
};

export type IssueFilterInput = z.infer<z.ZodObject<typeof issueFilterInputs>>;

/** Every condition must match; an empty list is no condition. */
export let buildIssueFilter = (input: IssueFilterInput): Record<string, any> | undefined => {
  let conditions: Record<string, any>[] = [];
  let oneOf = (field: string, values: string[] | undefined) => {
    if (values?.length) conditions.push({ [field]: { id: { in: values } } });
  };

  oneOf('team', input.teamIds);
  oneOf('project', input.projectIds);
  oneOf('cycle', input.cycleIds);
  oneOf('state', input.stateIds);

  if (!input.unassigned) {
    oneOf('assignee', input.assigneeIds);
  } else if (input.assigneeIds?.length) {
    conditions.push({
      or: [{ assignee: { null: true } }, { assignee: { id: { in: input.assigneeIds } } }]
    });
  } else {
    conditions.push({ assignee: { null: true } });
  }

  if (input.stateTypes?.length) conditions.push({ state: { type: { in: input.stateTypes } } });
  if (input.labelIds?.length) {
    conditions.push({ labels: { some: { id: { in: input.labelIds } } } });
  }
  if (input.priorities?.length) conditions.push({ priority: { in: input.priorities } });
  if (input.dueAfter) conditions.push({ dueDate: { gte: input.dueAfter } });
  if (input.dueBefore) conditions.push({ dueDate: { lte: input.dueBefore } });

  let text = input.text?.trim();
  if (text) {
    conditions.push({
      or: [
        { title: { containsIgnoreCase: text } },
        { description: { containsIgnoreCase: text } }
      ]
    });
  }

  return conditions.length > 0 ? { and: conditions } : undefined;
};
