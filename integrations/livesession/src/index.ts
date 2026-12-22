import { Slate } from 'slates';
import { spec } from './spec';
import {
  computeFunnel,
  computeMetric,
  createAlert,
  createFunnel,
  createWebhook,
  createWebsite,
  deleteAlert,
  deleteFunnel,
  deleteWebhook,
  listAlerts,
  listSessions,
  listWebhooks,
  listWebsites,
  setFunnelFavourite,
  updateAlert,
  updateFunnel,
  updateWebhook
} from './tools';
import { recordings, sessionRecorded } from './triggers/recordings-trigger-group';
import {
  customEvent,
  errorClick,
  javascriptError,
  networkError,
  rageClick,
  sessionAlerts
} from './triggers/session-alerts-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    listSessions,
    listAlerts,
    createAlert,
    updateAlert,
    deleteAlert,
    listWebhooks,
    createWebhook,
    updateWebhook,
    deleteWebhook,
    listWebsites,
    createWebsite,
    createFunnel,
    deleteFunnel,
    updateFunnel,
    setFunnelFavourite,
    computeFunnel,
    computeMetric
  ],
  triggerGroups: [sessionAlerts, recordings],
  triggers: [
    javascriptError,
    networkError,
    errorClick,
    rageClick,
    customEvent,
    sessionRecorded
  ]
});
