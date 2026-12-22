import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  cancelAppointment,
  checkAvailability,
  checkCertificate,
  createAppointment,
  createBlock,
  createCertificate,
  createClient,
  deleteBlock,
  deleteCertificate,
  deleteClient,
  getAccount,
  getAppointment,
  getAppointmentPayments,
  listAppointments,
  listAppointmentTypes,
  listBlocks,
  listCalendars,
  listCertificates,
  listClassAvailability,
  listClients,
  listForms,
  listLabels,
  listOrders,
  listProducts,
  rescheduleAppointment,
  updateAppointment,
  updateClient
} from './tools';
import { storeOrderCreated, storeOrders } from './triggers/orders';
export let provider = Slate.create({
  spec,
  tools: [
    listAppointments,
    getAppointment,
    createAppointment,
    updateAppointment,
    cancelAppointment,
    rescheduleAppointment,
    getAppointmentPayments,
    checkAvailability,
    listClassAvailability,
    createBlock,
    listBlocks,
    deleteBlock,
    listCalendars,
    listClients,
    createClient,
    updateClient,
    deleteClient,
    listAppointmentTypes,
    listForms,
    createCertificate,
    listCertificates,
    checkCertificate,
    deleteCertificate,
    listProducts,
    listOrders,
    listLabels,
    getAccount
  ],
  triggerGroups: [storeOrders],
  triggers: [storeOrderCreated],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://acuityscheduling.com/api/v1/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.acuityscheduling.com/api/v2/status.json'
      }
    })
  }
});
