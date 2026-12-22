import { createApiServiceError } from 'slates';
import type { z } from 'zod';

export const unsupportedInput = (type: z.ZodType, replacement?: string) =>
  type.describe(
    `No longer supported by Productlane; the request fails if set.${replacement ? ` ${replacement}` : ''}`
  );

export const rejectUnsupported = (input: object, keys: string[]) => {
  const used = keys.filter(key => (input as Record<string, unknown>)[key] != null);
  if (used.length) {
    throw createApiServiceError(
      `Productlane no longer supports setting ${used.join(', ')} on a company. Remove ${used.length > 1 ? 'these fields' : 'this field'} and try again.`
    );
  }
};

export const companyFields = (c: any, workspaceId: string) => ({
  companyId: c.id,
  name: c.name,
  domains: c.domains ?? [],
  autoAdd: null,
  size: c.size ?? null,
  revenue: c.revenue ?? null,
  tierId: c.tier_id ?? null,
  tierName: c.tier_name ?? null,
  statusId: c.status_id ?? null,
  statusName: c.status_name ?? null,
  statusColor: null,
  externalIds: c.external_ids ?? [],
  workspaceId,
  createdAt: c.created_at,
  updatedAt: c.updated_at
});
