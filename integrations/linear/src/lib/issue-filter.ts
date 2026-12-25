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

// Named like the fields of an issue, so only what a name doesn't say is described.
let ids = z.array(z.string()).optional();

export let issueFilterInputs = {
  teamIds: ids,
  assigneeIds: ids,
  unassigned: z
    .boolean()
    .optional()
    .describe('Issues without an assignee, beside those of assigneeIds'),
  projectIds: ids,
  cycleIds: ids,
  stateIds: ids,
  stateTypes: z.array(z.enum(stateTypes)).optional(),
  labelIds: ids,
  priorities: z
    .array(z.number().int().min(0).max(4))
    .optional()
    .describe('0=None, 1=Urgent, 2=High, 3=Medium, 4=Low'),
  dueAfter: z.string().optional().describe('Due on or after this day (YYYY-MM-DD)'),
  dueBefore: z.string().optional().describe('Due on or before this day (YYYY-MM-DD)'),
  text: z.string().optional().describe('In the title or description, ignoring case')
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
