import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  batchModifyEvents,
  createEvent,
  deleteEvent,
  findFreeBusy,
  getCalendar,
  getColors,
  getEvent,
  getSettings,
  listCalendarSharing,
  listCalendars,
  listEvents,
  manageCalendar,
  manageSharing,
  quickAddEvent,
  respondToEvent,
  updateEvent
} from './tools';
import { calendarEvents, eventCancelled, eventChanged } from './triggers';
export let provider = Slate.create({
  spec,
  tools: [
    createEvent,
    listEvents,
    getEvent,
    respondToEvent,
    updateEvent,
    batchModifyEvents,
    deleteEvent,
    quickAddEvent,
    listCalendars,
    getCalendar,
    manageCalendar,
    findFreeBusy,
    listCalendarSharing,
    manageSharing,
    getColors,
    getSettings
  ],
  triggerGroups: [calendarEvents],
  triggers: [eventChanged, eventCancelled],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://www.googleapis.com/calendar/v3/users/me/calendarList',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'google',
        url: 'https://www.google.com/appsstatus/dashboard/incidents.json',
        products: ['Google Calendar']
      }
    })
  }
});
