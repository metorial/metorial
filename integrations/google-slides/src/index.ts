import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  addImage,
  addShape,
  batchUpdate,
  createPresentation,
  deleteElement,
  editText,
  embedSheetsChart,
  getPresentation,
  getSlideThumbnail,
  manageSlides,
  manageSpeakerNotes,
  replaceText
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    createPresentation,
    getPresentation,
    getSlideThumbnail,
    manageSlides,
    editText,
    replaceText,
    addImage,
    addShape,
    manageSpeakerNotes,
    embedSheetsChart,
    batchUpdate,
    deleteElement
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://slides.googleapis.com/v1/presentations/test',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Slides']
      }
    })
  }
});
