import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  createBooking,
  createEventType,
  deleteEventType,
  getAvailableSlots,
  getBooking,
  getBusyTimes,
  getEventType,
  getProfile,
  listBookings,
  listCalendars,
  listEventTypes,
  manageBooking,
  manageOutOfOffice,
  manageSchedule,
  manageSlotReservation,
  updateEventType
} from './tools';
import { bookingEvents, bookingTriggers } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    listBookings,
    getBooking,
    createBooking,
    manageBooking,
    listEventTypes,
    getEventType,
    createEventType,
    updateEventType,
    deleteEventType,
    manageSchedule,
    getAvailableSlots,
    manageSlotReservation,
    manageOutOfOffice,
    getProfile,
    listCalendars,
    getBusyTimes
  ],
  triggerGroups: [bookingEvents],
  triggers: bookingTriggers,
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://api.cal.com/v2/me',
          expectStatus: [401]
        }
      ]
    })
  }
});
