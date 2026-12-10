import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  getFileUrl,
  getUserInfoTool,
  listMessagesTool,
  listSocialProfilesTool,
  manageMessageTool,
  manageOrganizationMembersTool,
  manageTeamsTool,
  scheduleMessageTool,
  shortenLinkTool,
  uploadMediaTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    scheduleMessageTool,
    listMessagesTool,
    manageMessageTool,
    listSocialProfilesTool,
    uploadMediaTool,
    getUserInfoTool,
    manageOrganizationMembersTool,
    manageTeamsTool,
    shortenLinkTool,
    getFileUrl
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://platform.hootsuite.com/v1/me',
          expectStatus: [401]
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://status.hootsuite.com/api/v2/status.json'
      }
    })
  }
});
