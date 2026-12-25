import { SlateTool } from 'slates';
import { z } from 'zod';
import { LinearClient } from '../lib/client';
import { estimateScale } from '../lib/estimates';
import { spec } from '../spec';

export let getWorkspaceBootstrapTool = SlateTool.create(spec, {
  name: 'Get Workspace Bootstrap',
  key: 'get_workspace_bootstrap',
  description: `Retrieves in one call what an app needs before it shows issues: the current user, the organization, the teams they are a member of with estimate scale and default state, and the workflow states, labels, people, open projects and current cycles.`,
  instructions: [
    'Keep "serverTime" as the starting point for "List Issue Changes" when loading the issues afterwards.',
    '"truncated" names the lists which were too long to read completely.'
  ],
  tags: {
    readOnly: true
  }
})
  .input(z.object({}))
  .output(
    z.object({
      viewer: z.object({
        userId: z.string(),
        name: z.string(),
        displayName: z.string().nullable(),
        email: z.string(),
        avatarUrl: z.string().nullable(),
        admin: z.boolean(),
        guest: z.boolean()
      }),
      organization: z.object({
        organizationId: z.string(),
        name: z.string(),
        urlKey: z.string().describe('Name of the workspace in URLs'),
        logoUrl: z.string().nullable()
      }),
      teams: z
        .array(
          z.object({
            teamId: z.string(),
            name: z.string(),
            key: z.string().describe('Prefix of the issue identifiers, like ENG'),
            color: z.string().nullable(),
            icon: z.string().nullable(),
            private: z.boolean(),
            timezone: z.string().nullable(),
            parentTeamId: z.string().nullable(),
            defaultStateId: z
              .string()
              .nullable()
              .describe('State of new issues when none is given'),
            triageEnabled: z.boolean(),
            triageStateId: z.string().nullable(),
            estimationType: z
              .string()
              .describe('notUsed, exponential, fibonacci, linear or tShirt'),
            estimateScale: z
              .array(z.object({ value: z.number(), label: z.string() }))
              .describe('Estimates to choose from; empty when the team does not estimate'),
            cyclesEnabled: z.boolean(),
            activeCycleId: z.string().nullable()
          })
        )
        .describe('Teams of the current user'),
      workflowStates: z
        .array(
          z.object({
            stateId: z.string(),
            teamId: z.string(),
            name: z.string(),
            type: z
              .string()
              .describe(
                'triage, backlog, unstarted, started, completed, canceled or duplicate'
              ),
            color: z.string(),
            position: z.number().describe('Position among the states of the same type')
          })
        )
        .describe('Workflow states of these teams'),
      labels: z
        .array(
          z.object({
            labelId: z.string(),
            name: z.string(),
            description: z.string().nullable(),
            color: z.string(),
            isGroup: z.boolean().describe('Groups hold labels and cannot be applied'),
            parentId: z.string().nullable().describe('Label group'),
            teamId: z.string().nullable().describe('null for workspace labels')
          })
        )
        .describe('Labels of the workspace and of these teams'),
      users: z
        .array(
          z.object({
            userId: z.string(),
            name: z.string(),
            displayName: z.string().nullable(),
            email: z.string(),
            avatarUrl: z.string().nullable(),
            active: z.boolean(),
            guest: z.boolean(),
            isApp: z.boolean().describe('An app or agent rather than a person')
          })
        )
        .describe('People and apps in the workspace, without disabled accounts'),
      projects: z
        .array(
          z.object({
            projectId: z.string(),
            name: z.string(),
            icon: z.string().nullable(),
            color: z.string().nullable(),
            url: z.string(),
            statusId: z.string(),
            statusName: z.string(),
            statusType: z.string().describe('backlog, planned, started or paused'),
            statusColor: z.string().nullable(),
            progress: z.number().describe('Completion progress as a decimal (0-1)'),
            startDate: z.string().nullable(),
            targetDate: z.string().nullable(),
            leadId: z.string().nullable(),
            teamIds: z.array(z.string())
          })
        )
        .describe('Projects of these teams which are neither completed nor canceled'),
      cycles: z
        .array(
          z.object({
            cycleId: z.string(),
            teamId: z.string(),
            name: z.string().nullable(),
            number: z.number(),
            startsAt: z.string(),
            endsAt: z.string(),
            progress: z.number(),
            isActive: z.boolean(),
            isNext: z.boolean()
          })
        )
        .describe('The active and the next cycle of each team'),
      truncated: z
        .array(z.string())
        .describe('Names of the lists above which are incomplete; normally empty'),
      serverTime: z.string().describe("Linear's clock when the call began")
    })
  )
  .handleInvocation(async ctx => {
    let client = new LinearClient(ctx.auth.token);
    let result = await client.getBootstrap();
    let { viewer, organization } = result;

    return {
      output: {
        viewer: {
          userId: viewer.id,
          name: viewer.name,
          displayName: viewer.displayName || null,
          email: viewer.email,
          avatarUrl: viewer.avatarUrl || null,
          admin: viewer.admin ?? false,
          guest: viewer.guest ?? false
        },
        organization: {
          organizationId: organization.id,
          name: organization.name,
          urlKey: organization.urlKey,
          logoUrl: organization.logoUrl || null
        },
        teams: result.teams.map(team => ({
          teamId: team.id,
          name: team.name,
          key: team.key,
          color: team.color || null,
          icon: team.icon || null,
          private: team.private ?? false,
          timezone: team.timezone || null,
          parentTeamId: team.parent?.id || null,
          defaultStateId: team.defaultIssueState?.id || null,
          triageEnabled: team.triageEnabled ?? false,
          triageStateId: team.triageIssueState?.id || null,
          estimationType: team.issueEstimationType,
          estimateScale: estimateScale(team),
          cyclesEnabled: team.cyclesEnabled ?? false,
          activeCycleId: team.activeCycle?.id || null
        })),
        workflowStates: result.states.map(state => ({
          stateId: state.id,
          teamId: state.team.id,
          name: state.name,
          type: state.type,
          color: state.color,
          position: state.position
        })),
        labels: result.labels.map(label => ({
          labelId: label.id,
          name: label.name,
          description: label.description || null,
          color: label.color,
          isGroup: label.isGroup ?? false,
          parentId: label.parent?.id || null,
          teamId: label.team?.id || null
        })),
        users: result.users.map(user => ({
          userId: user.id,
          name: user.name,
          displayName: user.displayName || null,
          email: user.email,
          avatarUrl: user.avatarUrl || null,
          active: user.active ?? true,
          guest: user.guest ?? false,
          isApp: user.app ?? false
        })),
        projects: result.projects.map(project => ({
          projectId: project.id,
          name: project.name,
          icon: project.icon || null,
          color: project.color || null,
          url: project.url,
          statusId: project.status.id,
          statusName: project.status.name,
          statusType: project.status.type,
          statusColor: project.status.color || null,
          progress: project.progress ?? 0,
          startDate: project.startDate || null,
          targetDate: project.targetDate || null,
          leadId: project.lead?.id || null,
          teamIds: project.teams.nodes.map((team: any) => team.id)
        })),
        cycles: result.cycles.map(cycle => ({
          cycleId: cycle.id,
          teamId: cycle.team.id,
          name: cycle.name || null,
          number: cycle.number,
          startsAt: cycle.startsAt,
          endsAt: cycle.endsAt,
          progress: cycle.progress ?? 0,
          isActive: cycle.isActive,
          isNext: cycle.isNext
        })),
        truncated: result.truncated,
        serverTime: result.serverTime
      },
      message: `Loaded **${organization.name}** with ${result.teams.length} teams, ${result.projects.length} projects and ${result.users.length} users`
    };
  })
  .build();
