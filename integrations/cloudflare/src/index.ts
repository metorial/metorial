import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  listDnsRecordsTool,
  listWorkersTool,
  listZonesTool,
  manageAccountTool,
  manageDnsRecordTool,
  manageDomainsTool,
  manageFirewallRulesTool,
  manageKvTool,
  manageLoadBalancerTool,
  manageNotificationsTool,
  managePagesTool,
  manageR2BucketsTool,
  manageSslCertificatesTool,
  manageStreamTool,
  manageWorkerRoutesTool,
  manageZoneTool,
  purgeCacheTool,
  queryAnalyticsTool,
  updateZoneSettingsTool
} from './tools';
import {
  pagesDeploymentEvents,
  pagesDeploymentFailed,
  pagesDeploymentSucceeded
} from './triggers';
export let provider = Slate.create({
  spec,
  triggerGroups: [pagesDeploymentEvents],
  triggers: [pagesDeploymentSucceeded, pagesDeploymentFailed],
  tools: [
    listDnsRecordsTool,
    manageDnsRecordTool,
    listZonesTool,
    manageZoneTool,
    purgeCacheTool,
    updateZoneSettingsTool,
    manageFirewallRulesTool,
    listWorkersTool,
    manageWorkerRoutesTool,
    manageKvTool,
    manageR2BucketsTool,
    manageLoadBalancerTool,
    managePagesTool,
    manageSslCertificatesTool,
    manageAccountTool,
    queryAnalyticsTool,
    manageDomainsTool,
    manageStreamTool,
    manageNotificationsTool
  ],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'public_endpoint',
          url: 'https://api.cloudflare.com/client/v4/ips',
          expectStatus: [200],
          bodyIncludes: '"success":true'
        },
        {
          name: 'unauthenticated_request',
          url: 'https://api.cloudflare.com/client/v4/user/tokens/verify',
          expectStatus: [400],
          bodyIncludes: '1001'
        }
      ],
      status: {
        format: 'statuspage',
        url: 'https://www.cloudflarestatus.com/api/v2/status.json'
      }
    })
  }
});
