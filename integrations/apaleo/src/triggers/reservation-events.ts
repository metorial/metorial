import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { ApaleoClient } from '../lib/client';
import { spec } from '../spec';

const overlap = 5 * 60_000;
const pageSize = 500;
const maxPages = 10;

const reservation = z
  .object({
    id: z.string().min(1),
    created: z.string(),
    modified: z.string(),
    bookingId: z.string().nullish(),
    status: z.string().nullish(),
    arrival: z.string().nullish(),
    departure: z.string().nullish(),
    property: z.object({ id: z.string() }).passthrough().nullish()
  })
  .passthrough();
const page = z.object({
  reservations: z.array(reservation).default([]),
  count: z.number().nullish()
});
const stateSchema = z.object({ since: z.number(), seen: z.array(z.string()) });
const eventSchema = z.object({
  kind: z.enum(['created', 'updated']),
  reservation
});
const output = z.object({
  reservationId: z.string(),
  bookingId: z.string().nullable(),
  propertyId: z.string().nullable(),
  status: z.string().nullable(),
  arrival: z.string().nullable(),
  departure: z.string().nullable(),
  createdAt: z.string(),
  modifiedAt: z.string(),
  reservation: z.record(z.string(), z.unknown())
});

// Government ID and tax numbers of guests are not needed by these events.
const withoutIds = (person: unknown) => {
  if (!person || typeof person !== 'object') return person;
  const { identificationNumber, identificationAdditionalNumber, personalTaxId, ...rest } =
    person as Record<string, unknown>;
  return rest;
};
const redact = (row: z.infer<typeof reservation>) => {
  const safe: z.infer<typeof reservation> = { ...row };
  if (safe.primaryGuest) safe.primaryGuest = withoutIds(safe.primaryGuest);
  if (safe.booker) safe.booker = withoutIds(safe.booker);
  if (Array.isArray(safe.additionalGuests))
    safe.additionalGuests = safe.additionalGuests.map(withoutIds);
  return safe;
};

export const reservationEvents = triggerGroup(spec, {
  key: 'reservation_events',
  name: 'Reservation Events',
  description: 'Detects new and changed reservations.',
  eventSchema
})
  .routingMatchers(async () => [])
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const now = Date.now();
      if (ctx.input.state == null)
        return { events: [], updatedState: { since: now, seen: [] } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'The saved Apaleo reservation checkpoint is invalid.'
      );
      const client = new ApaleoClient(ctx.auth.token);
      const from = state.since - overlap;
      const rows: z.infer<typeof reservation>[] = [];
      let through = now;
      let total: number | undefined;
      for (let pageNumber = 1; ; pageNumber++) {
        const result = parseWithServiceError(
          page,
          await client.listReservations({
            dateFilter: 'Modification',
            from: new Date(from).toISOString(),
            to: new Date(now).toISOString(),
            sort: 'updated:asc',
            pageNumber,
            pageSize
          }),
          'Apaleo returned an invalid reservation page.'
        );
        // Rows changed during paging leave the window and shift later pages.
        if (total !== undefined && result.count != null && result.count !== total)
          throw createApiServiceError(
            'Apaleo reservations changed while being read. The next check retries.'
          );
        total ??= result.count ?? undefined;
        rows.push(...result.reservations);
        if (result.reservations.length < pageSize) break;
        // Stop at the cap only once the next check would start later than this one did.
        if (pageNumber >= maxPages) {
          const last = Date.parse(rows.at(-1)!.modified);
          if (last - overlap > from) {
            through = last;
            break;
          }
        }
      }

      const previous = new Set(state.seen);
      const seen: string[] = [];
      const events: { payload: z.infer<typeof eventSchema>; idempotencyKey: string }[] = [];
      for (const row of rows) {
        const created = Date.parse(row.created);
        const found: [z.infer<typeof eventSchema>['kind'], string][] = [];
        if (created >= from) found.push(['created', `${row.id}:created`]);
        if (Date.parse(row.modified) > created)
          found.push(['updated', `${row.id}:${row.modified}`]);
        for (const [kind, key] of found) {
          if (Date.parse(row.modified) >= through - overlap) seen.push(key);
          if (previous.has(key)) continue;
          events.push({ payload: { kind, reservation: redact(row) }, idempotencyKey: key });
        }
      }
      return { events, updatedState: { since: through, seen } };
    }
  })
  .build();

const reservationTrigger = (kind: 'created' | 'updated', name: string, description: string) =>
  SlateTrigger.create(spec, { key: `reservation_${kind}`, name, description })
    .triggerGroup(reservationEvents)
    .input(eventSchema)
    .output(output)
    .eventAttributes(['reservationId', 'propertyId', 'status'])
    .matches(value => eventSchema.safeParse(value).data?.kind === kind)
    .map(async ({ input: { reservation: row } }) => ({
      type: `reservation.${kind}`,
      id: kind === 'created' ? row.id : `${row.id}:${row.modified}`,
      output: {
        reservationId: row.id,
        bookingId: row.bookingId ?? null,
        propertyId: row.property?.id ?? null,
        status: row.status ?? null,
        arrival: row.arrival ?? null,
        departure: row.departure ?? null,
        createdAt: row.created,
        modifiedAt: row.modified,
        reservation: row
      }
    }))
    .build();

export const reservationCreated = reservationTrigger(
  'created',
  'Reservation Created',
  'A new reservation was created.'
);
export const reservationUpdated = reservationTrigger(
  'updated',
  'Reservation Updated',
  'A reservation changed, including status changes such as check-in or cancellation.'
);
