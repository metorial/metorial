import type { LinearClient } from './client';
import { linearServiceError } from './errors';

let types = ['backlog', 'planned', 'started', 'paused', 'completed', 'canceled'];

/**
 * The status to set for a `state`, which Linear's inputs no longer take, or undefined when
 * the project is in one of that type already: "started" must not move it from "In Review"
 * back to "In Progress". "completed" is the type and "Completed" the status of that name, if
 * there is one. Few workspaces still have the type "paused", so that may be a name as well.
 *
 * A status can belong to one team, but Linear's schema doesn't tell which one does. Linear
 * itself refuses a status that the project's lead team can't use.
 */
export let projectStatusId = async (
  client: LinearClient,
  state: string,
  projectId?: string
): Promise<string | undefined> => {
  let { all, current } = await client.getProjectStatuses(projectId);
  let wanted = state.trim();
  let type = wanted.toLowerCase();
  let hasName = ({ name }: { name: string }) => name.toLowerCase() === type;

  let statuses = all
    .filter(status => !status.archivedAt)
    .sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type) || a.position - b.position);

  let isName = !types.includes(wanted) && statuses.some(hasName);
  if (current && (isName ? hasName(current) : current.type === type)) return undefined;

  let status =
    (isName ? undefined : statuses.find(status => status.type === type)) ??
    statuses.find(hasName);

  if (!status) {
    throw linearServiceError(
      `This workspace has no project status for "${state}". Use one of: ${statuses.map(({ name }) => name).join(', ')}.`
    );
  }
  return status.id;
};
