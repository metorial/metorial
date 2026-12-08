import type { SlatesInputInheritanceRule } from '@slates/proto';
import type z from 'zod';
import type { SlateConfigDocsReference } from '../docs';
import {
  type ResolvedInputSchema,
  resolveInputSchema,
  type VersionedSchemaInput
} from '../schema';

export class SlateConfig<ConfigType extends {}> {
  #configSchema: VersionedSchemaInput<ConfigType>;
  #docs: SlateConfigDocsReference[] | undefined;
  #inheritance: SlatesInputInheritanceRule[] | undefined;
  #configChanged:
    | ((params: {
        previousConfig: ConfigType | null;
        newConfig: ConfigType;
      }) => { config: ConfigType | undefined } | undefined)
    | null = null;
  #getDefaultConfig: (() => ConfigType) | null = null;

  private constructor(schema: VersionedSchemaInput<ConfigType>) {
    this.#configSchema = schema;
  }

  static create<ConfigType extends {}>(schema: VersionedSchemaInput<ConfigType>) {
    return new SlateConfig<ConfigType>(schema);
  }

  config<NewConfigType extends {}>(
    schema: VersionedSchemaInput<NewConfigType>
  ): SlateConfig<NewConfigType> {
    this.#configSchema = schema as any;
    return this as any as SlateConfig<NewConfigType>;
  }

  docs(docs: SlateConfigDocsReference[]): SlateConfig<ConfigType> {
    this.#docs = docs;
    return this;
  }

  inheritFrom(rules: SlatesInputInheritanceRule[]): SlateConfig<ConfigType> {
    this.#inheritance = rules;
    return this;
  }

  onConfigChanged(
    handler: (params: {
      previousConfig: ConfigType | null;
      newConfig: ConfigType;
    }) => { config: ConfigType | undefined } | undefined
  ): SlateConfig<ConfigType> {
    this.#configChanged = handler;
    return this;
  }

  getDefaultConfig(getter: () => ConfigType): SlateConfig<ConfigType> {
    this.#getDefaultConfig = getter;
    return this;
  }

  get configSchema(): z.ZodType<ConfigType> {
    return this.discoveryConfigSchema;
  }

  get discoveryConfigSchema(): z.ZodType<ConfigType> {
    return resolveInputSchema(this.#configSchema).latestSchema;
  }

  get resolvedConfigSchema(): ResolvedInputSchema<ConfigType> {
    return resolveInputSchema(this.#configSchema);
  }

  get rawConfigSchema(): VersionedSchemaInput<ConfigType> {
    return this.#configSchema;
  }

  parseConfig(raw: unknown): ConfigType {
    return this.resolvedConfigSchema.parse(raw);
  }

  safeParseConfig(raw: unknown): z.ZodSafeParseResult<ConfigType> {
    return this.resolvedConfigSchema.safeParse(raw);
  }

  get inheritance(): SlatesInputInheritanceRule[] {
    return this.#inheritance ?? [];
  }

  get docsReferences() {
    return this.#docs;
  }

  get handlers() {
    return {
      configChanged: this.#configChanged,
      getDefaultConfig: this.#getDefaultConfig
    };
  }
}

export let config = <ConfigType extends {}>(schema: VersionedSchemaInput<ConfigType>) =>
  SlateConfig.create<ConfigType>(schema);
