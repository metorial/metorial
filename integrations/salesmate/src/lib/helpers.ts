import { createApiServiceError } from 'slates';
import { Client } from './client';

export let normalizeSalesmateDomain = (value: string) => {
  let domain = value
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\.salesmate\.io\/?$/i, '')
    .toLowerCase();
  return /^[a-z0-9][a-z0-9-]*$/.test(domain) ? domain : null;
};

export let resolveSalesmateDomain = (ctx: {
  auth: { linkname: string };
  config: Record<string, unknown>;
}) =>
  normalizeSalesmateDomain(
    ctx.auth.linkname || (typeof ctx.config.domain === 'string' ? ctx.config.domain : '')
  );

export let createClient = (ctx: {
  auth: { token: string; linkname: string };
  config: Record<string, unknown>;
}) => {
  let domain = resolveSalesmateDomain(ctx);
  if (!domain) {
    throw createApiServiceError(
      'Enter your Salesmate subdomain or hostname in the API key connection.',
      {
        reason: 'salesmate_invalid_domain'
      }
    );
  }
  return new Client({ token: ctx.auth.token, domain });
};

export let resolveNoteModuleId = (input: { moduleId?: number; linkedModule?: string }) => {
  if (input.moduleId !== undefined) return input.moduleId;
  let modules: Record<string, number> = {
    contact: 1,
    task: 2,
    activity: 2,
    deal: 4,
    company: 5,
    product: 6
  };
  let moduleId = modules[input.linkedModule?.toLowerCase() ?? ''];
  if (!moduleId) {
    throw createApiServiceError(
      'Provide linkedModule (Contact, Company, Deal, Task, or Product), or call get_module_id and provide moduleId.',
      {
        reason: 'salesmate_missing_note_module'
      }
    );
  }
  return moduleId;
};

export let requireNoteRecordId = (recordId?: number) => {
  if (recordId === undefined) {
    throw createApiServiceError(
      'Provide linkedRecordId for the record containing the note. Call list_notes to find notes for a record.',
      {
        reason: 'salesmate_missing_note_record'
      }
    );
  }
  return recordId;
};
