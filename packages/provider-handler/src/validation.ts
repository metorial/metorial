import { ServiceError, validationError } from '@lowerdeck/error';
import { resolveInputSchema, type VersionedSchemaInput } from '@slates/provider';
import type z from 'zod';

export let zodToValidationError = (entity: string, message: string, e: z.ZodError) => {
  return validationError({
    message,
    entity,
    errors: e.issues.map(i => ({
      ...i,
      path: i.path.map(p => String(p))
    }))
  });
};

export let validate = <T>(
  schema: VersionedSchemaInput<T>,
  data: unknown,
  entity: string,
  message: string
): T => {
  let result = resolveInputSchema(schema).safeParse(data);
  if (!result.success) {
    throw new ServiceError(zodToValidationError(entity, message, result.error));
  }

  return result.data;
};

export let toJsonSchema = (
  schema: VersionedSchemaInput<any>,
  io: 'input' | 'output' = 'output'
) =>
  resolveInputSchema(schema).latestSchema.toJSONSchema({
    io,
    unrepresentable: 'any',
    override: ctx => {
      let def = ctx.zodSchema._zod.def;

      if (def.type === 'date') {
        ctx.jsonSchema.type = 'string';
        ctx.jsonSchema.format = 'date-time';
      }
      if (def.type === 'bigint') {
        ctx.jsonSchema.type = 'number';
      }
    }
  });
