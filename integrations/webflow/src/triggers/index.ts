import {
  createApiServiceError,
  parseWithServiceError,
  SlateTrigger,
  triggerGroup
} from 'slates';
import { z } from 'zod';
import { WebflowClient } from '../lib/client';
import { spec } from '../spec';

const id = z.string().regex(/^[a-f0-9]{24}$/i);
const selection = z.object({
  siteId: id.describe('Site to watch'),
  collectionId: id.describe('CMS collection to watch')
});
const resources = z.array(z.object({ id, displayName: z.string() }));
const item = z.object({
  id,
  cmsLocaleId: z.string().min(1).nullish(),
  createdOn: z.iso.datetime({ offset: true }),
  isArchived: z.boolean().default(false),
  isDraft: z.boolean().default(false),
  fieldData: z.object({ name: z.string().optional(), slug: z.string().optional() })
});
const event = item.extend({ ...selection.shape, source: z.literal('cms.items') });
const page = z.object({
  items: z.array(item).max(100),
  pagination: z.object({
    offset: z.literal(0).optional(),
    limit: z.int().min(1).max(100).default(100),
    total: z.int().nonnegative().optional()
  })
});
const timestamp = z.number().int().nonnegative().max(8_640_000_000_000_000);
const stateSchema = selection
  .extend({
    from: timestamp,
    narrowedTo: timestamp.optional()
  })
  .refine(value => value.narrowedTo === undefined || value.narrowedTo > value.from);
const output = selection.extend({
  itemId: id,
  cmsLocaleId: item.shape.cmsLocaleId,
  createdOn: z.string(),
  isDraft: z.boolean(),
  isArchived: z.boolean(),
  name: z.string().optional(),
  slug: z.string().optional()
});
const eventKey = (value: z.infer<typeof event>) =>
  `${value.siteId}:${value.collectionId}:${value.id}`;
const timestampOf = (ms: number) => new Date(ms).toISOString();
const settleMs = 5 * 60_000;
const initialWindowMs = 3_600_000;
const options = (values: z.infer<typeof resources>, query: string | null, token: unknown) => {
  const offset =
    parseWithServiceError(
      z.number().int().nonnegative().nullable(),
      token,
      'Invalid Webflow selection page token.'
    ) ?? 0;
  const filter = query?.trim().toLowerCase();
  const entries = values.filter(
    item => !filter || item.displayName.toLowerCase().includes(filter)
  );
  return {
    options: entries
      .slice(offset, offset + 50)
      .map(item => ({ label: item.displayName, value: item.id })),
    nextPageToken: offset + 50 < entries.length ? offset + 50 : null
  };
};
const collectionsFor = async (client: WebflowClient, siteId: string) =>
  parseWithServiceError(
    z.object({ collections: resources.default([]) }),
    await client.listCollections(siteId),
    'Invalid Webflow collection list.'
  ).collections;
const sitesFor = async (client: WebflowClient) =>
  parseWithServiceError(
    z.object({ sites: resources.default([]) }),
    await client.listSites(),
    'Invalid Webflow site list.'
  ).sites;

// https://developers.webflow.com/data/reference/cms/collection-items/staged-items/list-items
export const cmsItems = triggerGroup(spec, {
  key: 'cms_items',
  name: 'CMS Items',
  description: 'Find new items in a Webflow CMS collection.',
  eventSchema: event,
  selectionSchema: selection
})
  .selectionOptions({
    siteId: {
      list: async ctx => {
        return options(
          await sitesFor(new WebflowClient(ctx.auth.token)),
          ctx.input.query,
          ctx.input.pageToken
        );
      }
    },
    collectionId: {
      list: async ctx => {
        const siteId = id.safeParse(ctx.input.selection.siteId);
        if (!siteId.success) return { options: [], nextPageToken: null };
        return options(
          await collectionsFor(new WebflowClient(ctx.auth.token), siteId.data),
          ctx.input.query,
          ctx.input.pageToken
        );
      }
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { siteId, collectionId } = parseWithServiceError(
        selection,
        ctx.input.selection,
        'Select a Webflow site and CMS collection.'
      );
      const client = new WebflowClient(ctx.auth.token);
      if (!(await collectionsFor(client, siteId)).some(item => item.id === collectionId)) {
        throw createApiServiceError(
          'The selected collection does not belong to this Webflow site.'
        );
      }
      if (ctx.input.state === null)
        return { events: [], updatedState: { siteId, collectionId, from: Date.now() } };
      const state = parseWithServiceError(
        stateSchema,
        ctx.input.state,
        'Invalid Webflow CMS checkpoint.'
      );
      if (state.siteId !== siteId || state.collectionId !== collectionId) {
        throw createApiServiceError(
          'The Webflow CMS checkpoint belongs to a different collection.'
        );
      }
      const horizon = Date.now() - settleMs;
      let from = state.from;
      let narrowedTo = state.narrowedTo;
      const events = new Map<string, z.infer<typeof event>>();
      for (let attempt = 0; attempt < 8 && from < horizon; attempt++) {
        const to = Math.min(narrowedTo ?? from + initialWindowMs, horizon);
        const result = parseWithServiceError(
          page,
          await client.listCollectionItems(collectionId, {
            limit: 100,
            sortBy: 'createdOn',
            sortOrder: 'asc',
            'createdOn[gte]': timestampOf(from),
            'createdOn[lte]': timestampOf(to - 1)
          }),
          'Invalid Webflow CMS item page.'
        );
        const { limit } = result.pagination;
        if (result.items.length > limit) {
          throw createApiServiceError('Webflow returned an inconsistent CMS item count.');
        }
        for (const item of result.items) {
          const created = Date.parse(item.createdOn);
          if (created < from || created >= to) {
            throw createApiServiceError(
              'Webflow returned an item outside the requested creation window.'
            );
          }
        }
        // Offset paging can shift when items are deleted, so read only complete first pages.
        // `total` may count the whole collection, so only a full page means more remain.
        if (result.items.length === limit) {
          if (to - from === 1) {
            throw createApiServiceError(
              'Too many Webflow items share the same creation timestamp.'
            );
          }
          narrowedTo = from + Math.floor((to - from) / 2);
          continue;
        }
        for (const item of result.items) {
          const payload = { ...item, siteId, collectionId, source: 'cms.items' } as const;
          events.set(eventKey(payload), payload);
        }
        from = to;
        narrowedTo = undefined;
      }
      return {
        events: [...events].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: {
          siteId,
          collectionId,
          from,
          ...(narrowedTo === undefined ? {} : { narrowedTo })
        }
      };
    }
  })
  .routingMatchers(async ctx =>
    (await sitesFor(new WebflowClient(ctx.auth.token))).map(site => ({ siteId: site.id }))
  )
  .build();

export const cmsItemCreated = SlateTrigger.create(spec, {
  key: 'cms_item_created',
  name: 'CMS Item Created'
})
  .triggerGroup(cmsItems)
  .input(event)
  .output(output)
  .eventAttributes(['siteId', 'collectionId', 'itemId', 'cmsLocaleId'])
  .matches(payload => event.safeParse(payload).success)
  .map(async ctx => {
    const {
      id: itemId,
      siteId,
      collectionId,
      createdOn,
      cmsLocaleId,
      isDraft,
      isArchived,
      fieldData
    } = ctx.input;
    return {
      type: 'cms.item.created',
      id: eventKey(ctx.input),
      output: {
        itemId,
        siteId,
        collectionId,
        createdOn,
        cmsLocaleId,
        isDraft,
        isArchived,
        ...fieldData
      }
    };
  })
  .build();

const siteSelection = selection.pick({ siteId: true });
const submission = z.object({
  id: z.string().min(1),
  dateSubmitted: z.iso.datetime({ offset: true }),
  displayName: z.string().nullish(),
  formElementId: z.string().nullish(),
  localeId: z.string().nullish(),
  formResponse: z.record(z.string(), z.unknown()).nullish()
});
const submissionOutput = siteSelection.extend({
  submissionId: z.string(),
  submittedAt: z.string(),
  formName: z.string().nullish(),
  formElementId: z.string().nullish(),
  localeId: z.string().nullish(),
  data: z.record(z.string(), z.unknown()).describe('Submitted values by field name')
});
const submissionEvent = submissionOutput.extend({ type: z.literal('form.submitted') });
const submissionPage = z.object({
  formSubmissions: z.array(z.unknown()),
  pagination: z
    .object({ limit: z.int().positive().optional(), offset: z.int().optional() })
    .optional()
});
const formPage = z.object({
  forms: z.array(
    z.object({
      fields: z
        .record(
          z.string(),
          z.object({ displayName: z.string().nullish(), type: z.string().nullish() })
        )
        .nullish()
    })
  )
});
const submissionState = siteSelection.extend({
  from: timestamp,
  scan: z.object({ offset: z.int().positive(), startedAt: timestamp }).optional()
});
const submissionKey = (value: z.infer<typeof submissionEvent>) =>
  `${value.siteId}:${value.submissionId}`;
const passwordFields = async (client: WebflowClient, siteId: string) => {
  const names = new Set<string>();
  for (let offset = 0; offset < 1000; offset += 100) {
    const { forms } = parseWithServiceError(
      formPage,
      await client.listForms(siteId, { offset, limit: 100 }),
      'Invalid Webflow form list.'
    );
    for (const form of forms) {
      for (const field of Object.values(form.fields ?? {})) {
        if (field.type === 'Password' && field.displayName) names.add(field.displayName);
      }
    }
    if (forms.length < 100) break;
  }
  return names;
};

// https://developers.webflow.com/data/reference/forms/form-submissions/list-submissions-by-site
export const formSubmissions = triggerGroup(spec, {
  key: 'form_submissions',
  name: 'Form Submissions',
  description: 'Find new form submissions on a Webflow site.',
  eventSchema: submissionEvent,
  selectionSchema: siteSelection
})
  .selectionOptions({
    siteId: {
      list: async ctx =>
        options(
          await sitesFor(new WebflowClient(ctx.auth.token)),
          ctx.input.query,
          ctx.input.pageToken
        )
    }
  })
  .polling({
    intervalSeconds: 900,
    pollEvents: async ctx => {
      const { siteId } = parseWithServiceError(
        siteSelection,
        ctx.input.selection,
        'Select a Webflow site.'
      );
      if (ctx.input.state === null)
        return { events: [], updatedState: { siteId, from: Date.now() } };
      const state = parseWithServiceError(
        submissionState,
        ctx.input.state,
        'Invalid Webflow form checkpoint.'
      );
      if (state.siteId !== siteId) {
        throw createApiServiceError(
          'The Webflow form checkpoint belongs to a different site.'
        );
      }
      const client = new WebflowClient(ctx.auth.token);
      const startedAt = state.scan?.startedAt ?? Date.now();
      let offset = state.scan?.offset ?? 0;
      let complete = false;
      const found = new Map<string, z.infer<typeof submissionEvent>>();
      // The list has no documented order or date filter, so every page is read.
      for (let pages = 0; pages < 20 && !complete; pages++) {
        const result = parseWithServiceError(
          submissionPage,
          await client.listSiteFormSubmissions(siteId, { offset, limit: 100 }),
          'Invalid Webflow form submission page.'
        );
        if ((result.pagination?.offset ?? offset) !== offset) {
          throw createApiServiceError('Webflow returned a different submission page.');
        }
        const rows = result.formSubmissions;
        for (const row of rows) {
          const parsed = submission.safeParse(row);
          if (!parsed.success) {
            ctx.warn('webflow_form_submission_skipped');
            continue;
          }
          const value = parsed.data;
          if (Date.parse(value.dateSubmitted) < state.from) continue;
          const payload = {
            type: 'form.submitted' as const,
            siteId,
            submissionId: value.id,
            submittedAt: value.dateSubmitted,
            formName: value.displayName,
            formElementId: value.formElementId,
            localeId: value.localeId,
            data: value.formResponse ?? {}
          };
          found.set(submissionKey(payload), payload);
        }
        complete = rows.length < (result.pagination?.limit ?? 100);
        // Pages overlap so a deletion during the scan does not shift a row past it.
        if (!complete) offset += Math.max(1, rows.length - 10);
      }
      if (found.size) {
        const hidden = await passwordFields(client, siteId);
        for (const value of found.values()) {
          value.data = Object.fromEntries(
            Object.entries(value.data).filter(([name]) => !hidden.has(name))
          );
        }
      }
      return {
        events: [...found].map(([idempotencyKey, payload]) => ({ payload, idempotencyKey })),
        updatedState: complete
          ? { siteId, from: Math.max(state.from, startedAt - settleMs) }
          : { siteId, from: state.from, scan: { offset, startedAt } }
      };
    }
  })
  .routingMatchers(async ctx =>
    (await sitesFor(new WebflowClient(ctx.auth.token))).map(site => ({ siteId: site.id }))
  )
  .build();

export const formSubmitted = SlateTrigger.create(spec, {
  key: 'form_submitted',
  name: 'Form Submission Received',
  description: 'A visitor submits a form on the selected Webflow site.'
})
  .triggerGroup(formSubmissions)
  .input(submissionEvent)
  .output(submissionOutput)
  .eventAttributes(['siteId', 'submissionId', 'formElementId'])
  .matches(payload => submissionEvent.safeParse(payload).success)
  .map(async ({ input }) => {
    const { type, ...data } = input;
    return { type, id: submissionKey(input), output: data };
  })
  .build();
