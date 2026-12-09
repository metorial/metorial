import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createSandbox,
  createSnapshot,
  createVolume,
  createWebhook,
  deleteTemplate,
  deleteVolume,
  deleteWebhook,
  getLifecycleEvents,
  getSandbox,
  getWebhook,
  killSandbox,
  listSandboxes,
  listSnapshots,
  listTemplates,
  listVolumes,
  listWebhooks,
  pauseSandbox,
  resumeSandbox,
  setSandboxTimeout,
  updateWebhook
} from './tools';

export let provider = Slate.create({
  spec,
  triggers: [],
  tools: [
    createSandbox,
    listSandboxes,
    getSandbox,
    killSandbox,
    pauseSandbox,
    resumeSandbox,
    setSandboxTimeout,
    createSnapshot,
    listSnapshots,
    listTemplates,
    deleteTemplate,
    getLifecycleEvents,
    listWebhooks,
    getWebhook,
    createWebhook,
    updateWebhook,
    deleteWebhook,
    listVolumes,
    createVolume,
    deleteVolume
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.e2b.app/sandboxes',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.e2b.dev/api/v2/status.json'
      }
    })
  }
});
