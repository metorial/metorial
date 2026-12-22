import { Slate } from 'slates';
import { spec } from './spec';
import {
  batchTools,
  diagnosticTools,
  getFileUrl,
  intelligenceTools,
  monitorTools,
  webhookTools,
  webTools
} from './tools';
import { monitorChangeDetected, monitorChanges } from './triggers/monitor-changes';

export const provider = Slate.create({
  spec,
  triggerGroups: [monitorChanges],
  triggers: [monitorChangeDetected],
  tools: [
    ...webTools,
    ...intelligenceTools,
    ...batchTools,
    ...monitorTools,
    ...webhookTools,
    ...diagnosticTools,
    getFileUrl
  ]
});
