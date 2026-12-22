import { z } from 'zod';

export const contractStatuses = [
  'contract-sent-to-signer',
  'contract-signed',
  'contract-withdrawn',
  'signer-viewed-the-contract',
  'signer-signed',
  'signer-declined'
] as const;

const signer = z.object({
  id: z.string().min(1),
  name: z.string().nullish(),
  email: z.string().nullish(),
  signer_field_values: z.record(z.string(), z.unknown()).optional()
});

export const envelope = z.object({ status: z.string().min(1) });
export const contractEvent = z
  .object({
    status: z.enum(contractStatuses),
    data: z.object({
      contract: z.object({
        id: z.string().min(1),
        title: z.string().nullish(),
        metadata: z.string().nullish(),
        source: z.string().nullish(),
        test: z.enum(['yes', 'no']).nullish(),
        signers: z.array(signer).optional()
      }),
      signer: signer.optional(),
      reason_for_decline: z.string().nullish()
    })
  })
  .refine(
    event =>
      event.status === 'contract-signed' ||
      event.status === 'contract-withdrawn' ||
      !!event.data.signer
  );

export const eventKey = (event: z.infer<typeof contractEvent>) =>
  JSON.stringify([event.status, event.data.contract.id, event.data.signer?.id ?? null]);
