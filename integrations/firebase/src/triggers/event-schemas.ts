import { z } from 'zod';
import { remoteConfigVersionNumberSchema } from '../lib/remote-config';

export let updateTypeSchema = z.enum(['INCREMENTAL_UPDATE', 'FORCED_UPDATE', 'ROLLBACK']);

export let remoteConfigEventSchema = z.object({
  projectId: z.string().min(1),
  versionNumber: remoteConfigVersionNumberSchema,
  updateTime: z.iso.datetime({ offset: true }),
  updateType: updateTypeSchema,
  updateOrigin: z.string().optional(),
  updateUser: z
    .object({ name: z.string().optional(), email: z.string().optional() })
    .optional(),
  description: z.string().optional(),
  rollbackSource: remoteConfigVersionNumberSchema.optional()
});

export type RemoteConfigEvent = z.infer<typeof remoteConfigEventSchema>;

export let remoteConfigEventId = ({ projectId, versionNumber }: RemoteConfigEvent) =>
  `${projectId}:firebase:${versionNumber}`;
