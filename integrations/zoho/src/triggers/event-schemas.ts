import { z } from 'zod';

export const crmId = z.string().regex(/^[1-9]\d{0,29}$/);
export const crmTimestamp = z.iso.datetime({ offset: true });

export const dealRow = z.object({
  id: crmId,
  Deal_Name: z.string().nullable(),
  Stage: z.string().nullable(),
  Created_Time: crmTimestamp,
  Modified_Time: crmTimestamp
});

export const dealKind = z.enum(['crm.deal.created', 'crm.deal.updated']);
export const dealOutput = z.object({
  organizationId: crmId,
  dealId: crmId,
  name: z.string().nullable(),
  stage: z.string().nullable(),
  createdAt: crmTimestamp,
  modifiedAt: crmTimestamp
});
export const observedDealEvent = z.object({
  type: dealKind,
  eventId: z.string().min(1),
  deal: dealOutput
});
