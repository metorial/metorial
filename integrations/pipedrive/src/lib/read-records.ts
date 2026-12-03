import { ServiceError } from '@lowerdeck/error';
import { isApiErrorRecord } from '@slates/provider';
import { pipedriveServiceError } from './errors';

type Resource = 'deals' | 'persons' | 'products';
type Row = Record<string, unknown> & { id: number };
type Params = Record<string, string | number | undefined>;
type Get = (
  path: string,
  params?: Params
) => Promise<{
  data: unknown;
  additional_data?: { next_cursor?: string | null };
}>;

export interface ListOptions {
  start?: number;
  limit?: number;
  sort?: string;
}

const rowsOf = (data: unknown): Row[] => {
  if (data === null) return [];
  if (
    !Array.isArray(data) ||
    !data.every(row => isApiErrorRecord(row) && typeof row.id === 'number')
  ) {
    throw pipedriveServiceError('Pipedrive returned an invalid list of records.');
  }
  return data;
};

const parseSort = (sort?: string) =>
  sort?.split(',').map(part => {
    const match = /^([a-zA-Z0-9_]+)(?:\s+(asc|desc))?$/i.exec(part.trim());
    if (!match)
      throw pipedriveServiceError('Use a sort field with an optional ASC or DESC direction.');
    return {
      field: match[1]!,
      direction: match[2]?.toLowerCase() === 'desc' ? 'desc' : 'asc'
    };
  }) ?? [];

const sortAliases: Record<string, string> = {
  user_id: 'owner_id',
  email: 'emails',
  primary_email: 'emails',
  phone: 'phones',
  im: 'ims',
  cc_email: 'smart_bcc_email',
  label: 'label_ids',
  deleted: 'is_deleted',
  acv_currency: 'currency',
  arr_currency: 'currency',
  mrr_currency: 'currency',
  weighted_value_currency: 'currency'
};

const sortValue = (row: Row, field: string) => {
  const key = sortAliases[field] ?? field;
  let value = row[key];
  if (value === undefined && isApiErrorRecord(row.custom_fields))
    value = row.custom_fields[field];
  if (Array.isArray(value)) {
    if (['emails', 'phones', 'ims'].includes(key)) {
      return (value.find(item => item?.primary) ?? value[0])?.value;
    }
    if (!value.every(item => ['string', 'number', 'boolean'].includes(typeof item))) {
      throw pipedriveServiceError(
        `Sorting by "${field}" requires a scalar value or a list of IDs.`
      );
    }
    // v1 returned label IDs as a comma-separated string.
    return value.join(',');
  }
  if (isApiErrorRecord(value)) {
    if ('value' in value || 'name' in value) return value.value ?? value.name;
    throw pipedriveServiceError(`Sorting by "${field}" requires a scalar field.`);
  }
  return value;
};

const compareValues = (a: unknown, b: unknown): number => {
  if (a == null) return b == null ? 0 : -1;
  if (b == null) return 1;
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return String(a).localeCompare(String(b));
};

async function* pages(get: Get, path: string, params: Params) {
  const seen = new Set<string>();
  let cursor: string | null | undefined;
  do {
    const page = await get(path, { ...params, cursor: cursor ?? undefined });
    cursor = page.additional_data?.next_cursor;
    if (cursor) {
      if (seen.has(cursor))
        throw pipedriveServiceError('Pipedrive repeated a pagination cursor.');
      seen.add(cursor);
    }
    yield { rows: rowsOf(page.data), hasMore: Boolean(cursor) };
  } while (cursor);
}

async function optionalRelated<T>(get: () => Promise<T>, fallback: T) {
  try {
    return await get();
  } catch (error) {
    if (
      error instanceof ServiceError &&
      [403, 404].includes(Number(error.data.upstreamStatus))
    )
      return fallback;
    throw error;
  }
}

const relationships = {
  owner_name: { field: 'owner_id', path: '/users', attribute: 'name' },
  org_name: { field: 'org_id', path: '/organizations', attribute: 'name' },
  person_name: { field: 'person_id', path: '/persons', attribute: 'name' },
  stage_order_nr: { field: 'stage_id', path: '/stages', attribute: 'order_nr' }
} as const;

type Relationship = keyof typeof relationships;

const outputRelationships: Record<Resource, Relationship[]> = {
  deals: ['owner_name', 'org_name', 'person_name', 'stage_order_nr'],
  persons: ['owner_name', 'org_name'],
  products: ['owner_name']
};

const enrich = async (rows: Row[], fields: Relationship[], getV2: Get, getV1: Get) => {
  const related = async (field: string, path: string) => {
    const ids = [
      ...new Set(
        rows.map(row => row[field]).filter((id): id is number => typeof id === 'number')
      )
    ];
    const records = new Map<number, Row>();
    if (!ids.length) return records;
    const collect = (items: Row[]) => {
      for (const item of items) records.set(item.id, item);
    };
    if (path === '/users') {
      collect(await optionalRelated(async () => rowsOf((await getV1(path)).data), []));
    } else if (path === '/stages') {
      await optionalRelated(async () => {
        for await (const page of pages(getV2, path, { limit: 500 })) {
          collect(page.rows);
          if (ids.every(id => records.has(id))) break;
        }
      }, undefined);
    } else {
      for (let offset = 0; offset < ids.length; offset += 100) {
        const chunk = ids.slice(offset, offset + 100);
        await optionalRelated(async () => {
          for await (const page of pages(getV2, path, {
            ids: chunk.join(','),
            limit: chunk.length
          }))
            collect(page.rows);
        }, undefined);
      }
    }
    return records;
  };

  for (const key of fields) {
    const { field, path, attribute } = relationships[key];
    const records = await related(field, path);
    for (const row of rows) {
      const record = records.get(Number(row[field]));
      row[key] = record?.[attribute];
      if (key === 'stage_order_nr' && record)
        row.stage_probability = record.deal_probability ?? 100;
    }
  }
};

export const readRecords = async (
  getV2: Get,
  getV1: Get,
  resource: Resource,
  options: ListOptions & { id?: number },
  filters: Params = {}
) => {
  const path = `/${resource}`;
  const include: Params = resource === 'persons' ? { include_fields: 'open_deals_count' } : {};
  if (options.id !== undefined) {
    const response = await getV2(`${path}/${options.id}`, include);
    const rows = rowsOf(response.data == null ? [] : [response.data]);
    await enrich(rows, outputRelationships[resource], getV2, getV1);
    return { rows, totalCount: rows.length, hasMore: undefined };
  }
  const { start = 0, limit = 100 } = options;
  if (
    !Number.isSafeInteger(start) ||
    start < 0 ||
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 500
  ) {
    throw pipedriveServiceError(
      'Provide a non-negative integer start and a limit between 1 and 500.'
    );
  }

  const sort = parseSort(options.sort);
  const primary = sort[0];
  const nativeSort =
    sort.length === 1 && primary && ['id', 'update_time', 'add_time'].includes(primary.field);
  const localSort = sort.length > 0 && !nativeSort;
  const sortFields = sort.map(item => item.field);
  // Counts used for sorting must be requested explicitly in the v2 response.
  const optionalSortFields =
    resource === 'persons'
      ? [
          'open_deals_count',
          'related_open_deals_count',
          'closed_deals_count',
          'related_closed_deals_count',
          'participant_open_deals_count',
          'participant_closed_deals_count',
          'won_deals_count',
          'related_won_deals_count',
          'lost_deals_count',
          'related_lost_deals_count',
          'marketing_status',
          'doi_status',
          'track_open',
          'track_click'
        ]
      : ['products_count', 'participants_count', 'first_won_time', 'source_lead_id'];
  const commonOptionalFields = [
    'next_activity_id',
    'last_activity_id',
    'files_count',
    'notes_count',
    'followers_count',
    'email_messages_count',
    'activities_count',
    'done_activities_count',
    'undone_activities_count',
    'last_incoming_mail_time',
    'last_outgoing_mail_time',
    'smart_bcc_email'
  ];
  const requestedFields = sort
    .map(item => sortAliases[item.field] ?? item.field)
    .filter(
      field => optionalSortFields.includes(field) || commonOptionalFields.includes(field)
    );
  if (requestedFields.length) {
    if (resource === 'persons') requestedFields.push('open_deals_count');
    include.include_fields = [...new Set(requestedFields)].join(',');
  }
  const records: Row[] = [];
  let total = 0;
  let hasMore = false;
  let exhausted = false;
  for await (const page of pages(getV2, path, {
    ...filters,
    ...include,
    sort_by: nativeSort ? primary.field : undefined,
    sort_direction: nativeSort ? primary.direction : undefined,
    limit: localSort ? 500 : Math.min(500, start + limit)
  })) {
    const previous = total;
    total += page.rows.length;
    if (localSort) {
      records.push(...page.rows);
    } else {
      records.push(
        ...page.rows.slice(
          Math.max(0, start - previous),
          Math.max(0, start + limit - previous)
        )
      );
    }
    exhausted = !page.hasMore;
    hasMore = total > start + limit || page.hasMore;
    if (!localSort && total >= start + limit) break;
  }
  const weightedSort = resource === 'deals' && sortFields.includes('weighted_value');
  const needsStageProbability =
    weightedSort &&
    records.some(
      row =>
        row.probability == null &&
        row.stage_id != null &&
        typeof row.value === 'number' &&
        row.value !== 0
    );
  const sortRelationships = outputRelationships[resource].filter(
    key => sortFields.includes(key) || (key === 'stage_order_nr' && needsStageProbability)
  );
  await enrich(records, sortRelationships, getV2, getV1);
  // Derived legacy properties are needed only when callers explicitly sort by them.
  for (const row of records) {
    if (weightedSort) {
      let probability = row.probability ?? row.stage_probability;
      if (
        probability == null &&
        row.stage_id != null &&
        row.value &&
        row.probability == null
      ) {
        throw pipedriveServiceError(
          'The stage probability required to sort deals by weighted_value is unavailable.'
        );
      }
      row.weighted_value =
        typeof row.value === 'number' ? (row.value * Number(probability ?? 100)) / 100 : null;
    }
    if (resource === 'deals' && sortFields.includes('active'))
      row.active = row.status === 'open';
    if (resource === 'persons' && sortFields.includes('is_active'))
      row.is_active = !row.is_deleted;
    if (resource === 'persons' && sortFields.includes('delete_time'))
      row.delete_time = row.is_deleted ? row.update_time : null;
  }
  if (localSort) {
    for (const { field } of sort) {
      const key = sortAliases[field] ?? field;
      if (
        records.length &&
        !records.some(
          row =>
            Object.hasOwn(row, key) ||
            (isApiErrorRecord(row.custom_fields) && Object.hasOwn(row.custom_fields, key))
        )
      ) {
        throw pipedriveServiceError(
          `Pipedrive did not return the requested sort field "${field}".`
        );
      }
    }
    records.sort((a, b) => {
      for (const { field, direction } of sort) {
        const order = compareValues(sortValue(a, field), sortValue(b, field));
        if (order) return direction === 'desc' ? -order : order;
      }
      return a.id - b.id;
    });
  }
  const rows = localSort ? records.slice(start, start + limit) : records;
  const remainingRelationships = outputRelationships[resource].filter(
    key => !sortRelationships.includes(key)
  );
  await enrich(rows, remainingRelationships, getV2, getV1);
  return { rows, hasMore, totalCount: exhausted ? total : undefined };
};
