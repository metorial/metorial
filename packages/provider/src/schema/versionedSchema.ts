import type z from 'zod';

let VERSIONED_SCHEMA_BRAND = Symbol.for('@slates/provider/VersionedSchema');

let isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

let extractObjectSchema = (schema: z.ZodType<any, any, any>): z.ZodObject<any> | null => {
  let current: any = schema;
  let seen = new Set<any>();

  while (current && !seen.has(current)) {
    seen.add(current);
    let def = current._zod?.def;
    if (!def) break;

    if (def.type === 'object') {
      return current as z.ZodObject<any>;
    }

    if (def.type === 'pipe') {
      let inObj = def.in ? extractObjectSchema(def.in) : null;
      if (inObj) return inObj;
      let outObj = def.out ? extractObjectSchema(def.out) : null;
      if (outObj) return outObj;
      break;
    }

    if (
      def.type === 'default' ||
      def.type === 'prefault' ||
      def.type === 'catch' ||
      def.type === 'readonly'
    ) {
      current = def.innerType;
      continue;
    }

    break;
  }

  return null;
};

let allowsExtraKeys = (objSchema: z.ZodObject<any>): boolean => {
  let def = (objSchema._zod?.def ?? {}) as { catchall?: z.ZodType<any> };
  return Boolean(def.catchall && def.catchall._zod?.def?.type !== 'never');
};

let hasUnknownKeys = (schema: z.ZodType<any, any, any>, raw: unknown): boolean => {
  if (!isRecord(raw)) return false;

  let objSchema = extractObjectSchema(schema);
  if (!objSchema || allowsExtraKeys(objSchema)) return false;

  let shape = objSchema.shape ?? {};
  for (let key of Object.keys(raw)) {
    if (!Object.hasOwn(shape, key) && raw[key] !== undefined) {
      return true;
    }
  }

  return false;
};

let dropsKnownKeyFromOtherVersions = (
  schema: z.ZodType<any, any, any>,
  raw: unknown,
  allKnownKeys: Set<string>
): boolean => {
  if (!isRecord(raw) || allKnownKeys.size === 0) return false;

  let objSchema = extractObjectSchema(schema);
  if (!objSchema || allowsExtraKeys(objSchema)) return false;

  let shape = objSchema.shape ?? {};
  for (let key of Object.keys(raw)) {
    if (!Object.hasOwn(shape, key) && raw[key] !== undefined && allKnownKeys.has(key)) {
      return true;
    }
  }

  return false;
};

export interface ResolvedInputSchema<TOutput> {
  readonly baseSchema: z.ZodType<any, unknown>;
  readonly latestSchema: z.ZodType<TOutput, unknown>;
  readonly currentSchema: z.ZodType<TOutput, unknown>;
  readonly versions: readonly z.ZodType<TOutput, unknown>[];
  parse(raw: unknown): TOutput;
  safeParse(raw: unknown): z.ZodSafeParseResult<TOutput>;
}

export class VersionedSchema<TBase extends z.ZodObject<any>>
  implements ResolvedInputSchema<z.output<TBase>>
{
  readonly [VERSIONED_SCHEMA_BRAND] = true;
  readonly baseSchema: TBase;
  readonly versions: readonly [
    z.ZodType<z.output<TBase>, unknown>,
    ...z.ZodType<z.output<TBase>, unknown>[]
  ];
  readonly #allKnownKeys: Set<string>;

  constructor(
    baseSchema: TBase,
    versions: readonly [
      z.ZodType<z.output<TBase>, unknown>,
      ...z.ZodType<z.output<TBase>, unknown>[]
    ]
  ) {
    if (versions.length === 0) {
      throw new Error('VersionedSchema requires at least one version schema');
    }

    this.baseSchema = baseSchema;
    this.versions = versions;

    let knownKeys = new Set<string>();
    for (let version of versions) {
      let objSchema = extractObjectSchema(version);
      if (objSchema?.shape) {
        for (let key of Object.keys(objSchema.shape)) {
          knownKeys.add(key);
        }
      }
    }
    this.#allKnownKeys = knownKeys;
  }

  get latestSchema(): z.ZodType<z.output<TBase>, unknown> {
    return this.versions[this.versions.length - 1]!;
  }

  get currentSchema(): z.ZodType<z.output<TBase>, unknown> {
    return this.latestSchema;
  }

  safeParse(raw: unknown): z.ZodSafeParseResult<z.output<TBase>> {
    let bestError: z.ZodError<z.output<TBase>> | undefined;

    for (let i = this.versions.length - 1; i >= 0; i--) {
      let version = this.versions[i]!;
      if (hasUnknownKeys(version, raw)) continue;

      let res = version.safeParse(raw);
      if (res.success) return res;
      if (!bestError) bestError = res.error as z.ZodError<z.output<TBase>>;
    }

    for (let i = this.versions.length - 1; i >= 0; i--) {
      let version = this.versions[i]!;
      if (dropsKnownKeyFromOtherVersions(version, raw, this.#allKnownKeys)) continue;

      let res = version.safeParse(raw);
      if (res.success) return res;
      if (!bestError) bestError = res.error as z.ZodError<z.output<TBase>>;
    }

    if (!bestError) {
      let latestRes = this.latestSchema.safeParse(raw);
      if (latestRes.success) return latestRes;
      bestError = latestRes.error as z.ZodError<z.output<TBase>>;
    }

    return { success: false, error: bestError };
  }

  parse(raw: unknown): z.output<TBase> {
    let res = this.safeParse(raw);
    if (!res.success) {
      throw res.error;
    }

    return res.data;
  }

  toJSONSchema(params?: Parameters<z.ZodType<any>['toJSONSchema']>[0]) {
    return this.latestSchema.toJSONSchema(params);
  }
}

export type VersionedSchemaInput<TOutput = any> =
  | z.ZodType<TOutput, unknown>
  | ResolvedInputSchema<TOutput>;

export type InferVersionedSchemaOutput<TSchema> =
  TSchema extends ResolvedInputSchema<infer TOutput>
    ? TOutput
    : TSchema extends z.ZodType<infer TOutput, unknown>
      ? TOutput
      : never;

export let isVersionedSchema = (value: unknown): value is VersionedSchema<any> =>
  value instanceof VersionedSchema ||
  (typeof value === 'object' && value !== null && VERSIONED_SCHEMA_BRAND in value);

type KnownKeys<T> = {
  [K in keyof T as string extends K ? never : number extends K ? never : K]: T[K];
};

type CompatibleVersion<TBase extends z.ZodObject<any>, TVersion> =
  TVersion extends z.ZodType<z.output<TBase>, unknown>
    ? keyof KnownKeys<z.output<TVersion>> extends keyof KnownKeys<z.output<TBase>>
      ? TVersion
      : never
    : never;

export let defineVersionedSchema = <TBase extends z.ZodObject<any>>(base: TBase) => ({
  versions: <
    const TVersions extends readonly [
      z.ZodType<z.output<TBase>, unknown>,
      ...z.ZodType<z.output<TBase>, unknown>[]
    ]
  >(
    versions: TVersions & {
      readonly [K in keyof TVersions]: CompatibleVersion<TBase, TVersions[K]>;
    }
  ): VersionedSchema<TBase> => new VersionedSchema(base, versions)
});

export let resolveInputSchema = <TOutput>(
  input: VersionedSchemaInput<TOutput>
): ResolvedInputSchema<TOutput> => {
  if (isVersionedSchema(input)) {
    return input as ResolvedInputSchema<TOutput>;
  }

  if (
    typeof input === 'object' &&
    input !== null &&
    'latestSchema' in input &&
    'baseSchema' in input &&
    'versions' in input
  ) {
    return input as ResolvedInputSchema<TOutput>;
  }

  let zodSchema = input as z.ZodType<TOutput, unknown>;

  return {
    baseSchema: zodSchema,
    latestSchema: zodSchema,
    currentSchema: zodSchema,
    versions: [zodSchema],
    parse: (raw: unknown) => zodSchema.parse(raw),
    safeParse: (raw: unknown) => zodSchema.safeParse(raw)
  };
};
