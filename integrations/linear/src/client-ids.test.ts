import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  linearCalls,
  makeComment,
  makeIssue,
  makeTeam,
  page,
  runTool,
  setLinear
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let tools = await import('./tools');

let id = 'b3b0b5a4-8c1d-4e4f-9a35-0c7d7d1f2a11';
let times = { createdAt: '2026-12-25T00:00:00.000Z', updatedAt: '2026-12-25T00:00:00.000Z' };
let project = {
  ...times,
  id,
  name: 'New',
  description: '',
  url: 'https://linear.app/p',
  state: 'planned',
  progress: 0,
  status: { name: 'Planned' },
  teams: page([])
};
let cycle = {
  ...times,
  id,
  number: 1,
  startsAt: times.createdAt,
  endsAt: times.createdAt,
  progress: 0,
  team: makeTeam(1)
};

let creations: [any, Record<string, unknown>, Record<string, unknown>][] = [
  [
    tools.createIssueTool,
    { teamId: 'team-1', title: 'New' },
    { issueCreate: { success: true, issue: makeIssue(1, { id }) }, issues: page([]) }
  ],
  [
    tools.createCommentTool,
    { issueId: 'ENG-1', body: 'Hi' },
    { commentCreate: { success: true, comment: makeComment(1, { id }) } }
  ],
  [
    tools.createProjectTool,
    { name: 'New', teamIds: ['team-1'] },
    { projectCreate: { success: true, project } }
  ],
  [
    tools.createCycleTool,
    { teamId: 'team-1', startsAt: times.createdAt, endsAt: times.createdAt },
    { cycleCreate: { success: true, cycle } }
  ],
  [
    tools.createLabelTool,
    { name: 'New' },
    {
      issueLabelCreate: {
        success: true,
        issueLabel: { ...times, id, name: 'New', color: '#000', isGroup: false }
      }
    }
  ],
  [
    tools.createDocumentTool,
    { title: 'New', projectId: 'project-1' },
    {
      documentCreate: {
        success: true,
        document: { ...times, id, title: 'New', url: 'https://linear.app/d' }
      }
    }
  ]
];

describe('an id made by the caller', () => {
  it.each(
    creations.map(([tool, input, linear]) => [tool.key, tool, input, linear])
  )('%s passes it on', async (_key, tool, input, linear) => {
    setLinear(linear);
    await runTool(tool, { ...input, id });
    await runTool(tool, input);

    let sent = linearCalls().filter(call => call.variables.input);
    expect(sent.map(call => call.variables.input.id)).toEqual([id, undefined]);
    expect(() => tool.inputSchema.parse({ ...input, id: 'mine-1' })).toThrow();
  });

  it('is described without promises about an id used twice', () => {
    for (let tool of [...creations.map(([tool]) => tool), tools.linkAttachmentTool]) {
      let { id } = z.toJSONSchema(tool.inputSchema).properties as any;
      expect(id.description, tool.key).toMatch(/UUID v4/);
      expect(id.description, tool.key).not.toMatch(/refuse|safe/i);
      // Linear documents this for attachments only.
      expect(/URL/.test(id.description), tool.key).toBe(tool === tools.linkAttachmentTool);
    }
  });
});
