import { z } from 'zod';

export let activityScopeSchema = z.object({
  subscriptionId: z.uuid(),
  resourceGroupName: z
    .string()
    .regex(/^[\p{L}\p{N}_.()-]{1,90}$/u)
    .refine(name => !name.endsWith('.')),
  appName: z.string().regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,58}[A-Za-z0-9])?$/)
});

export let functionAppResourceId = ({
  subscriptionId,
  resourceGroupName,
  appName
}: z.infer<typeof activityScopeSchema>) =>
  `/subscriptions/${subscriptionId}/resourceGroups/${resourceGroupName}/providers/Microsoft.Web/sites/${appName}`;
