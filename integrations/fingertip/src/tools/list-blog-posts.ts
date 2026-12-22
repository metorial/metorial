import { SlateTool } from 'slates';
import { z } from 'zod';
import { rejectFingertipOperation } from '../lib/retirement';
import { spec } from '../spec';

export let listBlogPosts = SlateTool.create(spec, {
  name: 'List Blog Posts',
  key: 'list_blog_posts',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      siteId: z.string().describe('ID of the site to list blog posts for'),
      cursor: z.string().optional().describe('Pagination cursor'),
      pageSize: z
        .number()
        .optional()
        .describe('Number of items per page (default: 10, max: 25)'),
      sortBy: z
        .enum(['createdAt', 'updatedAt', 'publishedAt'])
        .optional()
        .describe('Field to sort by'),
      sortDirection: z.enum(['asc', 'desc']).optional().describe('Sort direction')
    })
  )
  .output(
    z.object({
      blogPosts: z.array(
        z.object({
          blogPostId: z.string(),
          slug: z.string(),
          title: z.string(),
          excerpt: z.string().nullable(),
          isFeatured: z.boolean(),
          status: z.string(),
          siteId: z.string(),
          publishedAt: z.string().nullable(),
          createdAt: z.string(),
          updatedAt: z.string()
        })
      ),
      total: z.number(),
      hasNextPage: z.boolean(),
      endCursor: z.string().optional()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();

export let getBlogPost = SlateTool.create(spec, {
  name: 'Get Blog Post',
  key: 'get_blog_post',
  description:
    'DEPRECATED — Fingertip closed on May 1, 2026. This operation is unavailable; the tool is retained only for compatibility.',
  instructions: ['Fingertip has closed. Do not use this tool for new workflows.'],
  tags: { readOnly: true, deprecated: true }
})
  .input(
    z.object({
      blogPostId: z.string().describe('ID of the blog post to retrieve')
    })
  )
  .output(
    z.object({
      blogPostId: z.string(),
      slug: z.string(),
      title: z.string(),
      excerpt: z.string().nullable(),
      html: z.string().nullable(),
      featureImageCaption: z.string().nullable(),
      isFeatured: z.boolean(),
      metaTitle: z.string().nullable(),
      metaDescription: z.string().nullable(),
      status: z.string(),
      siteId: z.string(),
      publishedAt: z.string().nullable(),
      createdAt: z.string(),
      updatedAt: z.string()
    })
  )
  .handleInvocation(async () => rejectFingertipOperation())
  .build();
