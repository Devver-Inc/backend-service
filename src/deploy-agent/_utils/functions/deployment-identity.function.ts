import { randomUUID } from 'node:crypto';

/**
 * Every deploy is a new deployment, as on the local server: a v4 UUID id and
 * its own preview host. The host has only the id's first 13 characters (48
 * random bits): the whole id would leave no room for the service in a DNS label.
 */
export const deploymentIdentity = (
  projectId: string,
  service: string,
  previewDomain: string,
): { id: string; host: string } => {
  const id = randomUUID();
  return {
    id,
    host: `${id.slice(0, 13)}--${service}--${projectId}.${previewDomain}`,
  };
};
