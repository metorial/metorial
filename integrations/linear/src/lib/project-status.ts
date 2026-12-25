import type { LinearClient } from './client';
import { linearServiceError } from './errors';

let types = ['backlog', 'planned', 'started', 'paused', 'completed', 'canceled'];

/**
 * The status for a `state`, which Linear's inputs no longer take: the first active one of
 * that type, or else the one with that name. Few workspaces still have the type "paused".
 */
export let projectStatusId = async (client: LinearClient, state: string): Promise<string> => {
  let statuses = (await client.listProjectStatuses())
    .filter(status => !status.archivedAt)
    .sort((a, b) => types.indexOf(a.type) - types.indexOf(b.type) || a.position - b.position);
  let wanted = state.trim().toLowerCase();
  let status =
    statuses.find(({ type }) => type === wanted) ??
    statuses.find(({ name }) => name.toLowerCase() === wanted);

  if (!status) {
    throw linearServiceError(
      `This workspace has no project status for "${state}". Use one of: ${statuses.map(({ name }) => name).join(', ')}.`
    );
  }
  return status.id;
};
