import z from 'zod';

export let slatesInputInheritanceSource = z.object({
  from: z.union([z.literal('credentials'), z.literal('config')]),
  fields: z.record(z.string(), z.string()),
  requiredSourceFields: z.array(z.string())
});

export type SlatesInputInheritanceSource = z.infer<typeof slatesInputInheritanceSource>;

export let slatesInputInheritanceRule = z.object({
  id: z.string(),
  sources: z.array(slatesInputInheritanceSource)
});

export type SlatesInputInheritanceRule = z.infer<typeof slatesInputInheritanceRule>;
