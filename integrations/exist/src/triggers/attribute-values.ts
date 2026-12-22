import { createHash } from 'node:crypto';
import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { Client } from '../lib/client';
import { spec } from '../spec';

const days = 7;
const selectionSchema = z.object({
  attribute: z
    .string()
    .regex(/^[A-Za-z0-9_-]+$/)
    .max(128)
    .describe('Attribute name from Get Attributes, for example steps.')
});
const value = z.union([z.number(), z.string()]);
const row = z.object({ date: z.iso.date(), value: value.nullable() });
const observed = z.object({
  date: row.shape.date,
  digest: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.number().int().nonnegative()
});
const checkpoint = selectionSchema.extend({
  username: z.string().min(1),
  values: z.array(observed).max(days)
});
const output = selectionSchema.extend({
  label: z.string(),
  date: row.shape.date,
  value
});
const event = output.extend({ revision: observed.shape.revision });
const eventId = (input: z.infer<typeof event>) =>
  `${input.attribute}:${input.date}:${input.revision}`;
const digestOf = (value: string | number) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');
const localWindow = (timezone: string) => {
  try {
    const parts = new Intl.DateTimeFormat('en', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(new Date());
    const part = (key: string) => parts.find(part => part.type === key)?.value;
    const today = `${part('year')}-${part('month')}-${part('day')}`;
    const start = new Date(Date.parse(`${today}T00:00:00Z`) - (days - 1) * 86_400_000);
    return { today, earliest: start.toISOString().slice(0, 10) };
  } catch {
    throw createApiServiceError('Exist returned an invalid account timezone.');
  }
};

export const attributeValues = triggerGroup(spec, {
  key: 'attribute_values',
  name: 'Daily Attribute Values',
  description: 'Watch one Exist attribute for new or changed daily values.',
  selectionSchema,
  eventSchema: event
})
  .polling({
    intervalSeconds: 900,
    async pollEvents({ auth, input }) {
      const { attribute } = parseWithServiceError(
        selectionSchema,
        input.selection,
        'Select an Exist attribute by its name.'
      );
      const saved =
        input.state == null
          ? null
          : parseWithServiceError(
              checkpoint,
              input.state,
              'Invalid Exist attribute checkpoint.'
            );
      const client = new Client(auth);
      const { username, timezone } = await client.getProfile();
      if (saved && (saved.username !== username || saved.attribute !== attribute)) {
        throw createApiServiceError(
          'The Exist account or attribute changed. Enable a new watch.'
        );
      }
      const { earliest, today } = localWindow(timezone);
      const page = await client.getAttributesWithValues({
        attributes: attribute,
        days,
        dateMax: today
      });
      const selected = page.results[0];
      if (
        page.next ||
        page.count !== 1 ||
        page.results.length !== 1 ||
        selected?.name !== attribute
      ) {
        throw createApiServiceError(
          'The selected Exist attribute is unavailable. Check your attribute name and read access.'
        );
      }
      const rows = parseWithServiceError(
        z.array(row).max(days),
        selected.values,
        'Exist returned invalid daily attribute values.'
      );
      if (
        new Set(rows.map(item => item.date)).size !== rows.length ||
        rows.some(item => item.date < earliest || item.date > today)
      ) {
        throw createApiServiceError(
          'Exist returned duplicate dates or values outside the requested window.'
        );
      }
      const observations = new Map(
        (saved?.values ?? [])
          .filter(item => item.date >= earliest && item.date <= today)
          .map(item => [item.date, item])
      );
      const events: { payload: z.infer<typeof event>; idempotencyKey: string }[] = [];
      for (const item of rows.sort((a, b) => a.date.localeCompare(b.date))) {
        if (item.value === null) continue;
        const digest = digestOf(item.value);
        const previous = observations.get(item.date);
        if (previous?.digest === digest) continue;
        const revision = (previous?.revision ?? -1) + 1;
        observations.set(item.date, { date: item.date, digest, revision });
        if (!saved) continue;
        const payload = {
          attribute,
          label: selected.label,
          date: item.date,
          value: item.value,
          revision
        };
        events.push({ payload, idempotencyKey: eventId(payload) });
      }
      return {
        events,
        updatedState: { username, attribute, values: [...observations.values()] }
      };
    }
  })
  .routingMatchers(async ({ auth }) => [
    { username: (await new Client(auth).getProfile()).username }
  ])
  .build();

export const attributeValueChanged = SlateTrigger.create(spec, {
  key: 'attribute_value_changed',
  name: 'Daily Attribute Value Changed'
})
  .triggerGroup(attributeValues)
  .input(event)
  .output(output)
  .eventAttributes(['attribute'])
  .matches(value => event.safeParse(value).success)
  .map(async ({ input: { revision, ...output } }) => ({
    type: 'attribute_value.changed',
    id: eventId({ ...output, revision }),
    output
  }))
  .build();
