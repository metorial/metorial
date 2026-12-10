import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createForm,
  getForm,
  getResponse,
  listResponses,
  manageWatches,
  setPublishSettings,
  updateForm
} from './tools';
// import { formResponses, newResponse } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createForm,
    getForm,
    updateForm,
    setPublishSettings,
    getResponse,
    listResponses,
    manageWatches
  ],
  // Parked: form activity is now observed through Google Drive file events.
  // The code under ./triggers is kept so the triggers can be registered again.
  // triggerGroups: [formResponses],
  // triggers: [newResponse]
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://forms.googleapis.com/v1/forms/test',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Forms']
      }
    })
  }
});
