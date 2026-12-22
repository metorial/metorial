import { Slate } from 'slates';
import { spec } from './spec';
import { createPrinters, finishDocuments, listPrintJobs, submitDocument } from './tools';
import { documentQueued, printQueue } from './triggers/print-queue';

export let provider = Slate.create({
  spec,
  tools: [submitDocument, listPrintJobs, createPrinters, finishDocuments],
  triggerGroups: [printQueue],
  triggers: [documentQueued]
});
