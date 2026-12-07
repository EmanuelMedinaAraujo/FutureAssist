import type { ServerConfig } from "@night-companion/shared";

export type OpenAiCredentials = {
  key: string;
  organization?: string;
  project?: string;
};

export function openAiCredentials(
  key: string,
  config: ServerConfig,
): OpenAiCredentials {
  return {
    key,
    organization: config.openAiOrganization,
    project: config.openAiProject,
  };
}

export function openAiHeaders({
  key,
  organization,
  project,
}: OpenAiCredentials): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Bearer ${key}` };
  if (organization) headers["OpenAI-Organization"] = organization;
  if (project) headers["OpenAI-Project"] = project;
  return headers;
}
