import { Slate } from 'slates';
import { spec } from './spec';
import {
  createGroup,
  deleteCredential,
  deleteGroup,
  generateCredentialPdf,
  getCredential,
  getGroup,
  getIssuer,
  issueCredential,
  listDesigns,
  listGroups,
  searchCredentials,
  updateCredential,
  updateGroup
} from './tools';
import { credentialChanged, credentialEvents } from './triggers/credential-events';

export let provider = Slate.create({
  spec,
  tools: [
    issueCredential,
    getCredential,
    updateCredential,
    deleteCredential,
    searchCredentials,
    createGroup,
    getGroup,
    updateGroup,
    deleteGroup,
    listGroups,
    listDesigns,
    getIssuer,
    generateCredentialPdf
  ],
  triggerGroups: [credentialEvents],
  triggers: [credentialChanged]
});
