import { Slate } from 'slates';
import { spec } from './spec';
import {
  createAppointment,
  createContact,
  createNonWorkingTime,
  createService,
  createVoucher,
  deleteAppointment,
  deleteContact,
  deleteNonWorkingTime,
  deleteService,
  getAppointment,
  getAvailableTimeSlots,
  getCompanyInfo,
  getWorkingTimes,
  listAppointments,
  listCalendars,
  listContacts,
  listNonWorkingTimes,
  listServiceGroups,
  listServices,
  listVouchers,
  updateAppointment,
  updateContact,
  updateService
} from './tools';
import {
  appointmentCreated,
  appointmentDeleted,
  appointmentEvents,
  appointmentModified
} from './triggers/appointment-events';

export let provider = Slate.create({
  spec,
  tools: [
    listAppointments,
    getAppointment,
    createAppointment,
    updateAppointment,
    deleteAppointment,
    listContacts,
    createContact,
    updateContact,
    deleteContact,
    listNonWorkingTimes,
    createNonWorkingTime,
    deleteNonWorkingTime,
    listCalendars,
    getAvailableTimeSlots,
    getWorkingTimes,
    listServices,
    createService,
    updateService,
    deleteService,
    listServiceGroups,
    createVoucher,
    listVouchers,
    getCompanyInfo
  ],
  triggerGroups: [appointmentEvents],
  triggers: [appointmentCreated, appointmentModified, appointmentDeleted]
});
