import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { type ListOptions, OwlClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().min(1);
const chainId = z.number().int().positive();
const address = z.string().regex(/^0x[0-9a-f]{40}$/i);
const project = z.object({ teamId: id, slug: id });
const user = z.object({
  userId: id,
  email: z.string(),
  fullName: z.string().optional(),
  externalId: z.string().optional()
});
const contract = z.object({
  chainId,
  address,
  contractName: z.string(),
  createdAt: z.number().optional(),
  contractTx: z.string().optional(),
  featureType: z.string().optional()
});
const userOutput = project.extend({ user });
const contractOutput = project.extend({ contract });
const userInput = userOutput.extend({ kind: z.literal('user') });
const contractInput = contractOutput.extend({ kind: z.literal('contract') });
const eventSchema = z.discriminatedUnion('kind', [userInput, contractInput]);
const pageSize = 100;
const maxRecords = 1000;
const snapshot = z.object({
  project,
  users: z.array(id).max(maxRecords),
  contracts: z.array(id).max(maxRecords)
});
const contractKey = ({ chainId, address }: z.infer<typeof contract>) =>
  `${chainId}:${address.toLowerCase()}`;
const eventKey = (event: z.infer<typeof eventSchema>) =>
  JSON.stringify([
    event.teamId,
    event.slug,
    event.kind,
    event.kind === 'user' ? event.user.userId : contractKey(event.contract)
  ]);
const snapshotError = (message: string) =>
  createApiServiceError(message, { reason: 'owl_protocol_project_snapshot_failed' });
type Project = z.infer<typeof project>;
const projectIdentity = async (api: OwlClient) =>
  parseWithServiceError(
    project,
    await api.getProject(),
    'Owl Protocol returned an invalid project identity.'
  );

async function scan<T>(
  schema: z.ZodType<T>,
  fetchPage: (params: ListOptions) => Promise<unknown>,
  key: (row: T) => string
) {
  const found = new Map<string, T>();
  const pageSchema = z.array(schema).max(pageSize);
  for (let skip = 0; skip <= maxRecords; skip += pageSize) {
    // The documented default ordering avoids excluding legacy records with absent sort fields.
    const rows = parseWithServiceError(
      pageSchema,
      await fetchPage({ limit: pageSize, skip }),
      'Owl Protocol returned an invalid record page.'
    );
    if (skip === maxRecords && rows.length) {
      throw snapshotError(
        'Project activity polling supports at most 1,000 records of each type.'
      );
    }
    for (const row of rows) {
      const recordId = key(row);
      if (found.has(recordId))
        throw snapshotError('Owl Protocol paging changed during the scan.');
      found.set(recordId, row);
    }
    if (rows.length < pageSize) return found;
  }
  throw snapshotError('Owl Protocol paging did not complete.');
}

export const projectRecords = triggerGroup(spec, {
  key: 'project_records',
  name: 'New Project Records',
  eventSchema
})
  .routingMatchers(async ({ auth }) => [
    await projectIdentity(new OwlClient({ token: auth.token }))
  ])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ({ auth, input }) => {
      const api = new OwlClient({ token: auth.token });
      const current = await projectIdentity(api);
      const state =
        input.state == null
          ? null
          : parseWithServiceError(
              snapshot,
              input.state,
              'Invalid Owl Protocol project snapshot.'
            );
      if (
        state &&
        (state.project.teamId !== current.teamId || state.project.slug !== current.slug)
      ) {
        throw snapshotError('The saved snapshot belongs to a different Owl Protocol project.');
      }
      const users = await scan(
        user,
        options => api.listUsers(options),
        row => row.userId
      );
      const contracts = await scan(
        contract,
        options => api.listProjectContracts(options),
        contractKey
      );
      const updatedState = {
        project: current,
        users: [...users.keys()],
        contracts: [...contracts.keys()]
      };
      if (!state) return { events: [], updatedState };
      const previousUsers = new Set(state.users);
      const previousContracts = new Set(state.contracts);
      const payloads: z.infer<typeof eventSchema>[] = [];
      for (const [key, user] of users) {
        if (!previousUsers.has(key)) payloads.push({ ...current, kind: 'user', user });
      }
      for (const [key, contract] of contracts) {
        if (!previousContracts.has(key))
          payloads.push({ ...current, kind: 'contract', contract });
      }
      return {
        events: payloads.map(payload => ({ payload, idempotencyKey: eventKey(payload) })),
        updatedState
      };
    }
  })
  .build();

export const projectUserAdded = SlateTrigger.create(spec, {
  key: 'project_user_added',
  name: 'Project User Added',
  description: 'Occurs when a new user ID is observed in the connected Owl Protocol project.'
})
  .triggerGroup(projectRecords)
  .input(userInput)
  .output(userOutput)
  .eventAttributes(['teamId', 'slug'])
  .matches(payload => userInput.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    id: eventKey({ ...output, kind }),
    type: 'project.user_added',
    output
  }))
  .build();

export const projectContractAdded = SlateTrigger.create(spec, {
  key: 'project_contract_added',
  name: 'Project Contract Added',
  description:
    'Occurs when a new chain and contract address is observed in the connected project.'
})
  .triggerGroup(projectRecords)
  .input(contractInput)
  .output(contractOutput)
  .eventAttributes(['teamId', 'slug'])
  .matches(payload => contractInput.safeParse(payload).success)
  .map(async ({ input: { kind, ...output } }) => ({
    id: eventKey({ ...output, kind }),
    type: 'project.contract_added',
    output
  }))
  .build();
