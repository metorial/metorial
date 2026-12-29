// The token exchange proves only the service account email; the key's project_id can be edited.
// Email formats: https://docs.cloud.google.com/iam/docs/service-account-types
let emailConfirmsProject = (email: string, projectNumber: string, projectId: string) =>
  email.endsWith(`@${projectId}.iam.gserviceaccount.com`) ||
  email === `${projectId}@appspot.gserviceaccount.com` ||
  email === `${projectNumber}-compute@developer.gserviceaccount.com`;

export let buildGoogleChatAppRoutingMatcher = (input: {
  projectNumber: string;
  projectId: string;
}) => ({
  installType: 'chat_app' as const,
  projectNumber: input.projectNumber.trim(),
  projectId: input.projectId.trim().toLowerCase()
});

export interface GoogleChatAuthLike {
  clientEmail?: string;
  projectNumber?: string;
  projectId?: string;
}

export let buildGoogleChatConnectionRoutingMatchers = (auth: GoogleChatAuthLike) => {
  let clientEmail = auth.clientEmail?.trim().toLowerCase();
  let projectNumber = auth.projectNumber?.trim();
  let projectId = auth.projectId?.trim().toLowerCase();
  // User OAuth connections and those without a project number cannot match app events.
  if (!clientEmail || !projectNumber || !projectId) return [];
  if (!emailConfirmsProject(clientEmail, projectNumber, projectId)) return [];
  return [buildGoogleChatAppRoutingMatcher({ projectNumber, projectId })];
};
