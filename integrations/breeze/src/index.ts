import { Slate } from 'slates';
import { spec } from './spec';
import {
  addContribution,
  assignTag,
  createEvent,
  createPerson,
  deleteEvent,
  deletePerson,
  getAccount,
  getEvent,
  getPerson,
  listAttendance,
  listEvents,
  listFormEntries,
  listForms,
  listPeople,
  listProfileFields,
  listTags,
  manageAttendance,
  manageFamily,
  manageTag,
  manageVolunteerRoles,
  manageVolunteers,
  queryAccountLog,
  removeFormEntry,
  searchPeople,
  updatePerson
} from './tools';
import {
  activityEvents,
  contributionAdded,
  formEntrySubmitted,
  personCreated
} from './triggers/events';
export let provider = Slate.create({
  spec,
  tools: [
    listPeople,
    searchPeople,
    getPerson,
    createPerson,
    updatePerson,
    deletePerson,
    listProfileFields,
    manageFamily,
    listTags,
    manageTag,
    assignTag,
    listEvents,
    getEvent,
    createEvent,
    deleteEvent,
    manageAttendance,
    listAttendance,
    addContribution,
    listForms,
    listFormEntries,
    removeFormEntry,
    manageVolunteers,
    manageVolunteerRoles,
    getAccount,
    queryAccountLog
  ],
  triggerGroups: [activityEvents],
  triggers: [personCreated, contributionAdded, formEntrySubmitted]
});
