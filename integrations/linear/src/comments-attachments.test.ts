import { describe, expect, it, vi } from 'vitest';
import {
  lastCall,
  makeComment,
  makeIssue,
  page,
  paged,
  runTool,
  setLinear,
  uuid
} from './testing/linear-api';

vi.mock('slates', async original => {
  let { withFakeLinear } = await import('./testing/linear-api');
  return withFakeLinear(await original());
});

let tools = await import('./tools');

describe('comments', () => {
  it('carry what a thread needs', async () => {
    let opening = makeComment(1, {
      resolvedAt: '2026-12-04T00:00:00.000Z',
      resolvingUser: { id: 'user-2' },
      quotedText: 'a passage'
    });
    let reply = makeComment(2, { parentId: uuid(1), editedAt: '2026-12-03T01:00:00.000Z' });
    setLinear({ issue: { comments: page([reply, opening]) } });

    let { comments } = await runTool(tools.listCommentsTool, { issueId: 'ENG-1' });

    expect(comments).toEqual([
      {
        commentId: uuid(2),
        body: 'Comment 2',
        url: 'https://linear.app/acme/issue/ENG-1#comment-2',
        authorId: 'user-1',
        authorName: 'ada',
        authorEmail: 'ada@example.com',
        parentId: uuid(1),
        authorAvatarUrl: 'https://example.com/ada.png',
        isExternalAuthor: false,
        editedAt: '2026-12-03T01:00:00.000Z',
        resolvedAt: null,
        resolvedById: null,
        quotedText: null,
        createdAt: '2026-12-03T00:00:00.000Z',
        updatedAt: '2026-12-03T00:00:00.000Z'
      },
      expect.objectContaining({
        parentId: null,
        resolvedAt: '2026-12-04T00:00:00.000Z',
        resolvedById: 'user-2',
        quotedText: 'a passage'
      })
    ]);
  });

  it('name authors who are not Linear users', async () => {
    setLinear({
      issue: {
        comments: page([
          makeComment(1, {
            user: null,
            externalUser: { displayName: 'Grace', avatarUrl: 'https://example.com/g.png' }
          }),
          makeComment(2, { user: null, botActor: { type: 'integration', name: 'GitHub' } }),
          makeComment(3, { user: null }),
          makeComment(4, {
            botActor: {
              type: 'oauthClient',
              name: 'Example App',
              userDisplayName: 'Alan',
              avatarUrl: 'https://example.com/alan.png'
            }
          })
        ])
      }
    });

    let { comments } = await runTool(tools.listCommentsTool, { issueId: 'ENG-1' });

    expect(
      comments.map((c: any) => [
        c.authorId,
        c.authorName,
        c.authorAvatarUrl,
        c.isExternalAuthor
      ])
    ).toEqual([
      [null, 'Grace', 'https://example.com/g.png', true],
      [null, 'GitHub', null, true],
      [null, null, null, false],
      ['user-1', 'Alan', 'https://example.com/alan.png', false]
    ]);
  });

  it('come in pages', async () => {
    let all = Array.from({ length: 5 }, (_, i) => makeComment(i));
    setLinear({ issue: { comments: paged(all) } });

    let first = await runTool(tools.listCommentsTool, { issueId: 'ENG-1', first: 3 });
    expect(first).toMatchObject({ hasNextPage: true, nextCursor: '3' });

    let rest = await runTool(tools.listCommentsTool, {
      issueId: 'ENG-1',
      first: 3,
      after: first.nextCursor
    });
    expect(rest.comments.map((c: any) => c.commentId)).toEqual([uuid(3), uuid(4)]);
    expect(rest.hasNextPage).toBe(false);
  });

  it('and issues can name whom the app writes for', async () => {
    let shown = { createAsUser: 'Alan', displayIconUrl: 'https://example.com/alan.png' };
    let botActor = { type: 'oauthClient', name: 'Example App', userDisplayName: 'Alan' };
    setLinear({
      commentCreate: { success: true, comment: makeComment(1, { user: null, botActor }) },
      issueCreate: { success: true, issue: makeIssue(1) }
    });

    let comment = await runTool(tools.createCommentTool, {
      issueId: 'ENG-1',
      body: 'Hi',
      ...shown
    });
    await runTool(tools.createIssueTool, { teamId: 'team-1', title: 'New', ...shown });

    expect(comment).toMatchObject({ authorId: null, authorName: 'Alan' });
    expect(lastCall('CommentCreate')?.variables.input).toMatchObject(shown);
    expect(lastCall('IssueCreate')?.variables.input).toMatchObject(shown);
  });

  it('come from create_comment without what only a thread needs', async () => {
    setLinear({
      commentCreate: { success: true, comment: makeComment(2, { parentId: uuid(1) }) }
    });

    let created = await runTool(tools.createCommentTool, {
      issueId: 'ENG-1',
      body: 'Comment 2',
      parentId: uuid(1)
    });

    expect(created).toEqual({
      commentId: uuid(2),
      body: 'Comment 2',
      url: 'https://linear.app/acme/issue/ENG-1#comment-2',
      authorId: 'user-1',
      authorName: 'ada',
      authorEmail: 'ada@example.com',
      issueId: uuid(1),
      issueIdentifier: 'ENG-1',
      issueTitle: 'Issue 1',
      createdAt: '2026-12-03T00:00:00.000Z',
      updatedAt: '2026-12-03T00:00:00.000Z'
    });
  });
});

describe('attachments', () => {
  let attachment = {
    id: uuid(5),
    title: 'Fix login',
    subtitle: null,
    url: 'https://example.com/pull/1',
    metadata: { station: 'thread-1' },
    sourceType: 'oauthClient',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z',
    creator: makeIssue(1).assignee,
    issue: { id: uuid(1), identifier: 'ENG-1', title: 'Issue 1' }
  };
  let row = {
    attachmentId: uuid(5),
    url: 'https://example.com/pull/1',
    title: 'Fix login',
    subtitle: null,
    sourceType: 'oauthClient',
    metadata: { station: 'thread-1' },
    creatorId: 'user-1',
    creatorName: 'ada',
    createdAt: '2026-12-25T00:00:00.000Z',
    updatedAt: '2026-12-25T00:00:00.000Z'
  };

  it('link a URL with data of the caller', async () => {
    setLinear({ attachmentCreate: { success: true, attachment } });
    let input = {
      id: 'b3b0b5a4-8c1d-4e4f-9a35-0c7d7d1f2a11',
      issueId: 'ENG-1',
      url: 'https://example.com/pull/1',
      title: 'Fix login',
      metadata: { station: 'thread-1' }
    };

    expect(await runTool(tools.linkAttachmentTool, input)).toEqual(row);
    expect(lastCall('AttachmentCreate')?.variables.input).toEqual(input);
  });

  it('come with an issue only when it is asked for with details', async () => {
    setLinear({ issue: makeIssue(1, { attachments: page([attachment], true) }) });

    let plain = await runTool(tools.getIssueTool, { issueId: 'ENG-1' });
    expect(plain).not.toHaveProperty('attachments');
    expect(lastCall('Issue')?.query).not.toMatch(/attachments/);

    let detailed = await runTool(tools.getIssueTool, { issueId: 'ENG-1', detailed: true });
    expect(detailed).toMatchObject({ attachments: [row], hasMoreAttachments: true });
  });
});
