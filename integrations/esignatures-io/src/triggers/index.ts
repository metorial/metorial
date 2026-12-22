import { SlateTrigger } from 'slates';
import { z } from 'zod';
import { spec } from '../spec';
import { contracts } from './contracts-trigger-group';
import { contractEvent, eventKey } from './event-schemas';

export { contracts } from './contracts-trigger-group';

const output = z.object({
  contractId: z.string(),
  title: z.string().nullable(),
  source: z.string().nullable(),
  test: z.boolean().nullable(),
  signerId: z.string().nullable(),
  details: contractEvent
});

const triggerDefinitions = [
  [
    'contract_sent_to_signer',
    'Contract Sent to Signer',
    'contract-sent-to-signer',
    'contract.sent_to_signer'
  ],
  ['contract_signed', 'Contract Signed', 'contract-signed', 'contract.signed'],
  ['contract_withdrawn', 'Contract Withdrawn', 'contract-withdrawn', 'contract.withdrawn'],
  ['signer_viewed', 'Signer Viewed Contract', 'signer-viewed-the-contract', 'signer.viewed'],
  ['signer_signed', 'Signer Signed Contract', 'signer-signed', 'signer.signed'],
  ['signer_declined', 'Signer Declined Contract', 'signer-declined', 'signer.declined']
] as const;

export const contractTriggers = triggerDefinitions.map(([key, name, status, type]) =>
  SlateTrigger.create(spec, { key, name })
    .triggerGroup(contracts)
    .input(contractEvent)
    .output(output)
    .eventAttributes(['contractId', 'signerId', 'source', 'test'])
    .matches(payload => {
      const event = contractEvent.safeParse(payload);
      return event.success && event.data.status === status;
    })
    .map(async ({ input }) => {
      const { contract, signer } = input.data;
      return {
        type,
        id: eventKey(input),
        output: {
          contractId: contract.id,
          title: contract.title ?? null,
          source: contract.source ?? null,
          test: contract.test == null ? null : contract.test === 'yes',
          signerId: signer?.id ?? null,
          details: input
        }
      };
    })
    .build()
);
