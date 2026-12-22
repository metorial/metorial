import { Slate } from 'slates';
import { spec } from './spec';
import { motherDuckTools } from './tools';
import { databaseSnapshots, snapshotCreated } from './triggers/database-snapshots';

export let provider = Slate.create({
  spec,
  tools: motherDuckTools,
  triggerGroups: [databaseSnapshots],
  triggers: [snapshotCreated]
});
