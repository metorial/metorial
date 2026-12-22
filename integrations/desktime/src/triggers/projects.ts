import { parseWithServiceError, SlateTrigger, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client, getEmployeeRecord } from '../lib/client';
import { spec } from '../spec';

const id = z.union([z.int().positive(), z.string().regex(/^[1-9]\d*$/)]);
const project = z.object({
  id,
  name: z.string(),
  created_at_iso: z.iso.datetime({ offset: true })
});
const output = z.object({
  projectId: z.string(),
  name: z.string(),
  createdAt: z.iso.datetime()
});

export const projectEvents = triggerGroup(spec, {
  key: 'projects',
  name: 'Projects',
  eventSchema: output
})
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      const { projects } = parseWithServiceError(
        z.object({ projects: z.array(project) }),
        await new Client(ctx.auth).getProjects(),
        'DeskTime returned an invalid active project list.'
      );
      const events = new Map<string, z.infer<typeof output>>();
      for (const project of projects) {
        const created = Date.parse(project.created_at_iso);
        if (created < now - 60 * 60_000 || created > now) continue;
        const projectId = String(project.id);
        events.set(projectId, {
          projectId,
          name: project.name,
          createdAt: new Date(created).toISOString()
        });
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ idempotencyKey, payload }))
      };
    }
  })
  .routingMatchers(async ctx => {
    const employee = getEmployeeRecord(await new Client(ctx.auth).getCurrentUser());
    const employeeId = parseWithServiceError(
      id,
      employee.id,
      'DeskTime did not return an employee ID.'
    );
    return [{ employeeId: String(employeeId) }];
  })
  .build();

export const projectCreated = SlateTrigger.create(spec, {
  key: 'project_created',
  name: 'Project Created'
})
  .triggerGroup(projectEvents)
  .input(output)
  .output(output)
  .eventAttributes(['projectId'])
  .matches(payload => output.safeParse(payload).success)
  .map(async ({ input }) => ({ type: 'project.created', id: input.projectId, output: input }))
  .build();
