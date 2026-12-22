import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  compositeRequest,
  createRecord,
  deleteRecord,
  describeObject,
  getOrgLimits,
  getRecord,
  getUserInfo,
  manageBulkJob,
  manageChatter,
  queryRecords,
  runReport,
  searchRecords,
  updateRecord,
  upsertRecord
} from './tools';
import { salesforceRecordChanged, salesforceRecordChanges } from './triggers/record-changes';
export let provider = Slate.create({
  spec,
  tools: [
    getRecord,
    createRecord,
    updateRecord,
    deleteRecord,
    upsertRecord,
    queryRecords,
    searchRecords,
    describeObject,
    manageBulkJob,
    compositeRequest,
    runReport,
    getOrgLimits,
    getUserInfo,
    manageChatter
  ],
  triggerGroups: [salesforceRecordChanges],
  triggers: [salesforceRecordChanged],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'identity_service',
          url: 'https://login.salesforce.com/.well-known/openid-configuration',
          expectStatus: [200],
          bodyIncludes: 'issuer'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://login.salesforce.com/services/oauth2/userinfo',
          expectStatus: [403],
          bodyIncludes: 'Missing_OAuth_Token'
        }
      ]
    })
  }
});
