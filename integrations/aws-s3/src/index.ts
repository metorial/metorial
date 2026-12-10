import { createPublicHealthCheck, Slate } from 'slates';
import { spec } from './spec';
import {
  copyObjectTool,
  deleteObjectsTool,
  generatePresignedUrlTool,
  getBucketInfoTool,
  getObjectTool,
  listBucketsTool,
  listObjectsTool,
  listObjectVersionsTool,
  manageBucketLifecycleTool,
  manageBucketPolicyTool,
  manageBucketTagsTool,
  manageBucketTool,
  manageObjectTagsTool,
  putObjectTool
} from './tools';
export let provider = Slate.create({
  spec,
  tools: [
    listBucketsTool,
    manageBucketTool,
    listObjectsTool,
    getObjectTool,
    putObjectTool,
    deleteObjectsTool,
    copyObjectTool,
    generatePresignedUrlTool,
    manageObjectTagsTool,
    getBucketInfoTool,
    listObjectVersionsTool,
    manageBucketTagsTool,
    manageBucketPolicyTool,
    manageBucketLifecycleTool
  ],
  triggers: [],
  health: {
    publicCheck: createPublicHealthCheck({
      probes: [
        {
          name: 'unauthenticated_request',
          url: 'https://s3.amazonaws.com/metorial-health-probe-nonexistent-bucket',
          expectStatus: [404],
          bodyIncludes: 'NoSuchBucket'
        }
      ]
    })
  }
});
