import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createEvent,
  getAttendee,
  getEvent,
  getEventDescription,
  getOrder,
  getUser,
  listAttendees,
  listEvents,
  listOrders,
  manageDiscount,
  manageEvent,
  manageOrganizer,
  manageTicketClass,
  manageVenue,
  publishEvent,
  updateEvent
} from './tools';
import {
  orderChanged,
  organizationOrders
} from './triggers/organization-orders-trigger-group';
export let provider = Slate.create({
  spec,
  tools: [
    getEvent,
    getAttendee,
    getEventDescription,
    manageEvent,
    listEvents,
    createEvent,
    updateEvent,
    publishEvent,
    manageTicketClass,
    listOrders,
    getOrder,
    listAttendees,
    manageVenue,
    manageDiscount,
    manageOrganizer,
    getUser
  ],
  triggerGroups: [organizationOrders],
  triggers: [orderChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.eventbriteapi.com/v3/users/me/',
          expectStatus: [401]
        }
      ]
    })
  }
});
