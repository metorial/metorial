import { parseWithServiceError, SlateTrigger, seenEntryKey, triggerGroup } from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const statuses = ['signed', 'opened'] as const;
const maxPages = 100;
const text = z.union([z.string(), z.number()]).nullish();
const rowSchema = z.object({
  ID: z.union([z.string().min(1), z.number()]),
  SubjectLine: text,
  CompanyName: text,
  DateCreated: text,
  OriginalDateSent: text,
  DateSigned: text,
  ProposalOpened: text,
  SignedFirstName: text,
  SignedSurname: text,
  SignedEmail: text,
  CurrencyCode: text,
  OneOffTotal: text,
  MonthlyTotal: text,
  QuarterlyTotal: text,
  AnnualTotal: text,
  ProposalView: text
});
const outputSchema = z.object({
  proposalId: z.string(),
  subject: z.string().nullable(),
  companyName: z.string().nullable(),
  dateCreated: z.string().nullable(),
  dateSent: z.string().nullable(),
  dateOpened: z.string().nullable(),
  dateSigned: z.string().nullable(),
  signerName: z.string().nullable(),
  signerEmail: z.string().nullable(),
  currencyCode: z.string().nullable(),
  oneOffTotal: z.string().nullable(),
  monthlyTotal: z.string().nullable(),
  quarterlyTotal: z.string().nullable(),
  annualTotal: z.string().nullable(),
  url: z.string().nullable()
});
const eventSchema = outputSchema.extend({ status: z.enum(statuses) });
const stateSchema = z.object({ signed: z.array(z.string()), opened: z.array(z.string()) });

const value = (input: string | number | null | undefined) =>
  input === null || input === undefined || input === '' ? null : String(input);

const toEvent = (
  status: (typeof statuses)[number],
  row: z.infer<typeof rowSchema>
): z.infer<typeof eventSchema> => ({
  status,
  proposalId: String(row.ID),
  subject: value(row.SubjectLine),
  companyName: value(row.CompanyName),
  dateCreated: value(row.DateCreated),
  dateSent: value(row.OriginalDateSent),
  dateOpened: value(row.ProposalOpened),
  dateSigned: value(row.DateSigned),
  signerName:
    [value(row.SignedFirstName), value(row.SignedSurname)].filter(Boolean).join(' ') || null,
  signerEmail: value(row.SignedEmail),
  currencyCode: value(row.CurrencyCode),
  oneOffTotal: value(row.OneOffTotal),
  monthlyTotal: value(row.MonthlyTotal),
  quarterlyTotal: value(row.QuarterlyTotal),
  annualTotal: value(row.AnnualTotal),
  url: value(row.ProposalView)
});

// The list order is undocumented, so every page is read and compared by ID.
const listAll = async (client: Client, status: (typeof statuses)[number]) => {
  const rows = new Map<string, z.infer<typeof rowSchema>>();
  for (let page = 1; page <= maxPages; page++) {
    const response = parseWithServiceError(
      z.object({ data: z.array(z.unknown()) }),
      await client.listProposalsByStatus(status, page, 100),
      'Better Proposals returned an invalid proposal list.'
    );
    const before = rows.size;
    for (const item of response.data) {
      const row = rowSchema.safeParse(item);
      if (row.success) rows.set(String(row.data.ID), row.data);
    }
    if (rows.size === before) return { rows, complete: true };
  }
  return { rows, complete: false };
};

export const proposalEvents = triggerGroup(spec, {
  key: 'proposal_events',
  name: 'Proposal Events',
  eventSchema
})
  .routingMatchers(async ctx => [{ connection: seenEntryKey(ctx.auth.token) }])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const state =
        ctx.input.state == null
          ? null
          : parseWithServiceError(
              stateSchema,
              ctx.input.state,
              'The saved Better Proposals checkpoint is invalid.'
            );
      const client = new Client({ token: ctx.auth.token });
      const updatedState: z.infer<typeof stateSchema> = { signed: [], opened: [] };
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const status of statuses) {
        const { rows, complete } = await listAll(client, status);
        const previous = new Set(state?.[status]);
        // Signed proposals only accumulate, so a page limit must not fail every later check.
        if (!complete) ctx.warn(`better_proposals_${status}_page_limit`);
        updatedState[status] = complete
          ? [...rows.keys()]
          : [...new Set([...previous, ...rows.keys()])];
        if (!state) continue;
        for (const [id, row] of rows)
          if (!previous.has(id))
            events.push({
              idempotencyKey: `better-proposals:${status}:${id}`,
              payload: toEvent(status, row)
            });
      }
      return { events, updatedState };
    }
  })
  .build();

export const proposalTriggers = statuses.map(status =>
  SlateTrigger.create(spec, {
    key: `proposal_${status}`,
    name: status === 'signed' ? 'Proposal Signed' : 'Proposal Opened',
    description:
      status === 'signed'
        ? 'Runs when a proposal is signed.'
        : 'Runs when a recipient opens a proposal.'
  })
    .triggerGroup(proposalEvents)
    .input(eventSchema)
    .output(outputSchema)
    .eventAttributes(['proposalId', 'companyName'])
    .matches(payload => {
      const event = eventSchema.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input: { status: _, ...output } }) => ({
      type: `proposal.${status}`,
      id: output.proposalId,
      output
    }))
    .build()
);
