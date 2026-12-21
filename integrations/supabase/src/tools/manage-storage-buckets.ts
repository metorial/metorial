import { notFoundError, ServiceError } from '@lowerdeck/error';
import { createApiServiceError, SlateTool } from 'slates';
import { z } from 'zod';
import { ManagementClient } from '../lib/client';
import { requireProjectRef } from '../lib/errors';
import { spec } from '../spec';

export let manageStorageBuckets = SlateTool.create(spec, {
  name: 'Manage Storage Buckets',
  key: 'manage_storage_buckets',
  description: `List storage buckets in a Supabase project or get a bucket by ID. Use the Supabase Dashboard or project Storage API to create, update, empty, or delete buckets.`,
  tags: {
    readOnly: true
  }
})
  .input(
    z.object({
      projectRef: z
        .string()
        .regex(
          /^[a-z0-9]{20}$/,
          'projectRef must be a 20-character lowercase alphanumeric project reference'
        )
        .optional()
        .describe('Project reference ID (uses config.projectRef if not provided)'),
      action: z
        .enum(['list', 'get', 'create', 'update', 'empty', 'delete'])
        .describe(
          'Management API actions are list and get. Bucket changes require the project Storage API.'
        ),
      bucketId: z
        .string()
        .optional()
        .describe('Bucket ID (required for get, update, empty, delete)'),
      name: z.string().optional().describe('Bucket name (required for create)'),
      isPublic: z.boolean().optional().describe('Whether the bucket is publicly accessible'),
      fileSizeLimit: z.number().optional().describe('Maximum file size in bytes'),
      allowedMimeTypes: z
        .array(z.string())
        .optional()
        .describe('Allowed MIME types for uploads')
    })
  )
  .output(
    z.object({
      buckets: z
        .array(
          z.object({
            bucketId: z.string().describe('Bucket ID'),
            name: z.string().describe('Bucket name'),
            isPublic: z.boolean().describe('Whether the bucket is public'),
            fileSizeLimit: z.number().optional().describe('File size limit in bytes'),
            allowedMimeTypes: z.array(z.string()).optional().describe('Allowed MIME types'),
            createdAt: z.string().optional().describe('Creation timestamp')
          })
        )
        .optional()
        .describe('List of buckets (for list action)'),
      bucket: z
        .object({
          bucketId: z.string().describe('Bucket ID'),
          name: z.string().describe('Bucket name'),
          isPublic: z.boolean().describe('Whether the bucket is public'),
          fileSizeLimit: z.number().optional().describe('File size limit in bytes'),
          allowedMimeTypes: z.array(z.string()).optional().describe('Allowed MIME types'),
          createdAt: z.string().optional().describe('Creation timestamp')
        })
        .optional()
        .describe('Bucket details'),
      deleted: z.boolean().optional().describe('Whether the bucket was deleted'),
      emptied: z.boolean().optional().describe('Whether the bucket was emptied')
    })
  )
  .handleInvocation(async ctx => {
    let { action, bucketId } = ctx.input;
    if (action !== 'list' && action !== 'get') {
      throw createApiServiceError(
        'Bucket changes require the project Storage API. Use the Supabase Dashboard Storage page or a Storage API client with permission to manage this bucket.'
      );
    }
    if (action === 'get' && !bucketId) {
      throw createApiServiceError('bucketId is required for get action');
    }

    let projectRef = requireProjectRef(ctx.input.projectRef ?? ctx.config.projectRef);
    let client = new ManagementClient(ctx.auth.token);
    let mapBucket = (b: any) => ({
      bucketId: b.id ?? '',
      name: b.name ?? '',
      isPublic: b.public ?? false,
      fileSizeLimit: b.file_size_limit ?? undefined,
      allowedMimeTypes: b.allowed_mime_types ?? undefined,
      createdAt: b.created_at ?? undefined
    });

    let data = await client.listStorageBuckets(projectRef);
    if (!Array.isArray(data)) {
      throw createApiServiceError('Supabase returned an invalid storage bucket list.');
    }
    let buckets = data.map(mapBucket);
    if (action === 'list') {
      return {
        output: { buckets },
        message: `Found **${buckets.length}** storage buckets in project **${projectRef}**.`
      };
    }

    let bucket = buckets.find(item => item.bucketId === bucketId);
    if (!bucket)
      throw new ServiceError(notFoundError({ entity: 'storage bucket', id: bucketId }));
    return {
      output: { bucket },
      message: `Retrieved bucket **${bucket.name}**.`
    };
  })
  .build();
