import { createPublicHealthCheck, Slate } from 'slates';
import { toolCategories } from './categories';
import { spec } from './spec';
import {
  coreCancelItemJob,
  coreCreateItem,
  coreDeleteItem,
  coreGetItem,
  coreGetItemJob,
  coreGetOperationState,
  coreListItems,
  coreListWorkspaces,
  coreUpdateItem,
  datafactoryCreateDataflow,
  datafactoryCreatePipeline,
  datafactoryExecuteQuery,
  datafactoryGetPipeline,
  datafactoryListDataflows,
  datafactoryListPipelines,
  datafactoryRunPipeline,
  docsApiExamples,
  docsBestPractices,
  docsItemDefinitions,
  docsPlatformApiSpec,
  docsWorkloadApiSpec,
  docsWorkloads,
  onelakeCreateDirectory,
  onelakeDeleteDirectory,
  onelakeDeleteFile,
  onelakeDownloadFile,
  onelakeGetTable,
  onelakeGetTableConfig,
  onelakeGetTableNamespace,
  onelakeListFiles,
  onelakeListItems,
  onelakeListItemsDfs,
  onelakeListTableNamespaces,
  onelakeListTables,
  onelakeListWorkspaces,
  onelakeUploadFile
} from './tools';
import { itemJobEvents, itemJobFinished } from './triggers/item-jobs';

export let provider = Slate.create({
  spec,
  toolCategories,
  tools: [
    docsWorkloads,
    docsWorkloadApiSpec,
    docsPlatformApiSpec,
    docsItemDefinitions,
    docsBestPractices,
    docsApiExamples,
    onelakeListWorkspaces,
    onelakeListItems,
    onelakeListItemsDfs,
    onelakeListFiles,
    onelakeDownloadFile,
    onelakeUploadFile,
    onelakeDeleteFile,
    onelakeCreateDirectory,
    onelakeDeleteDirectory,
    onelakeGetTableConfig,
    onelakeListTableNamespaces,
    onelakeGetTableNamespace,
    onelakeListTables,
    onelakeGetTable,
    coreCreateItem,
    coreListWorkspaces,
    coreListItems,
    coreGetItem,
    coreUpdateItem,
    coreDeleteItem,
    coreGetOperationState,
    coreGetItemJob,
    coreCancelItemJob,
    datafactoryListPipelines,
    datafactoryCreatePipeline,
    datafactoryGetPipeline,
    datafactoryRunPipeline,
    datafactoryListDataflows,
    datafactoryCreateDataflow,
    datafactoryExecuteQuery
  ],
  triggerGroups: [itemJobEvents],
  triggers: [itemJobFinished],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.fabric.microsoft.com/v1/workspaces',
          expectStatus: [401]
        }
      ]
    })
  }
});
