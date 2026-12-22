import { createPublicHealthCheck, Slate } from '@slates/provider';
import { spec } from './spec';
import {
  createForm,
  deleteForm,
  deleteResponses,
  downloadResponseFile,
  getForm,
  getFormInsights,
  getResponses,
  listForms,
  listThemes,
  listWorkspaces,
  manageFormMessages,
  manageImage,
  manageTheme,
  manageTranslation,
  manageWebhook,
  manageWorkspace,
  patchForm,
  updateForm
} from './tools';
import { formResponses, typeformTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listForms,
    getForm,
    createForm,
    updateForm,
    patchForm,
    deleteForm,
    getResponses,
    downloadResponseFile,
    deleteResponses,
    listWorkspaces,
    manageWorkspace,
    listThemes,
    manageTheme,
    manageImage,
    manageWebhook,
    manageFormMessages,
    manageTranslation,
    getFormInsights
  ],
  triggerGroups: [formResponses],
  triggers: typeformTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.typeform.com/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.typeform.com/api/v2/status.json'
      }
    })
  }
});
