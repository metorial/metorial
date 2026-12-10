import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  batchModifyContacts,
  copyOtherContact,
  createContact,
  createContactGroup,
  deleteContact,
  deleteContactGroup,
  getContact,
  getContactGroup,
  getMyProfile,
  listContactGroups,
  listContacts,
  listOtherContacts,
  manageContactPhoto,
  modifyGroupMembers,
  searchContacts,
  searchDirectory,
  searchOtherContacts,
  updateContact,
  updateContactGroup
} from './tools';
import { contactChanged, contactEvents } from './triggers/contact-events';

export let provider = Slate.create({
  spec,
  tools: [
    createContact,
    getContact,
    updateContact,
    deleteContact,
    listContacts,
    searchContacts,
    createContactGroup,
    updateContactGroup,
    deleteContactGroup,
    listContactGroups,
    getContactGroup,
    modifyGroupMembers,
    listOtherContacts,
    searchOtherContacts,
    copyOtherContact,
    searchDirectory,
    getMyProfile,
    manageContactPhoto,
    batchModifyContacts
  ],
  triggerGroups: [contactEvents],
  triggers: [contactChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://people.googleapis.com/v1/people/me?personFields=names',
          expectStatus: [403]
        }
      ]
    })
  }
});
