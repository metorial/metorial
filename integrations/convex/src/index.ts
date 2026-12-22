import { Slate } from 'slates';
import { spec } from './spec';
import {
  downloadFile,
  generateUploadUrl,
  getDeploymentInfo,
  getDocumentDeltas,
  listDocuments,
  manageEnvironmentVariables,
  runAction,
  runMutation,
  runQuery
} from './tools';
import { deploymentAudit, deploymentAuditLogged } from './triggers/deployment-audit';
export let provider = Slate.create({
  spec,
  triggerGroups: [deploymentAudit],
  tools: [
    runQuery,
    runMutation,
    runAction,
    listDocuments,
    getDocumentDeltas,
    manageEnvironmentVariables,
    generateUploadUrl,
    getDeploymentInfo,
    downloadFile
  ],
  triggers: [deploymentAuditLogged]
});
