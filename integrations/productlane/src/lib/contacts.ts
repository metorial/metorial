import { createApiServiceError } from 'slates';

export const contactBody = (input: {
  email?: string;
  name?: string;
  companyId?: string;
  companyName?: string;
  companyExternalId?: string;
}) => {
  const links = [input.companyId, input.companyName, input.companyExternalId];
  if (links.filter(value => value !== undefined).length > 1) {
    throw createApiServiceError(
      'Provide only one of companyId, companyName, companyExternalId.'
    );
  }
  return {
    email: input.email,
    name: input.name,
    company_id: input.companyId,
    company_name: input.companyName,
    company_external_id: input.companyExternalId
  };
};

export const contactFields = (c: any, workspaceId: string) => ({
  contactId: c.id,
  email: c.email ?? null,
  name: c.name ?? null,
  imageUrl: c.image_url ?? null,
  companyId: c.company_id ?? null,
  workspaceId,
  createdAt: c.created_at,
  updatedAt: c.updated_at
});
