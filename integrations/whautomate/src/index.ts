import { Slate } from 'slates';
import { spec } from './spec';
import {
  getAppointmentSlots,
  getMessages,
  getTag,
  listLocations,
  manageAppointment,
  manageBroadcast,
  manageClass,
  manageClassParticipants,
  manageClient,
  manageClientTags,
  manageContact,
  manageContactTags,
  manageSegment,
  manageService,
  manageServiceCategory,
  manageStaff,
  searchAppointments,
  searchClasses,
  searchClients,
  searchContacts,
  sendMessage
} from './tools';
import { contactCreated, contactEvents } from './triggers/contact-events-trigger-group';

export let provider = Slate.create({
  spec,
  tools: [
    manageClient,
    searchClients,
    manageClientTags,
    manageContact,
    searchContacts,
    manageContactTags,
    sendMessage,
    getMessages,
    getTag,
    manageSegment,
    manageBroadcast,
    manageAppointment,
    searchAppointments,
    getAppointmentSlots,
    manageClass,
    searchClasses,
    manageClassParticipants,
    manageService,
    manageServiceCategory,
    manageStaff,
    listLocations
  ],
  triggerGroups: [contactEvents],
  triggers: [contactCreated]
});
