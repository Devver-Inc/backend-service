import { createHmac } from 'node:crypto';

/** Namespace, Argo app name and manifest folder of a project: stable across renames. */
export const projectNamespace = (projectId: string): string => `p-${projectId}`;

/** The pod that builds and runs a code service: its Service, StatefulSet and manifest folder. */
export const agentName = (service: string): string => `agent-${service}`;

/** Without a service, the project's git pod. */
export const agentUrl = (projectId: string, service?: string): string =>
  `http://${service ? agentName(service) : 'deploy-agent'}.${projectNamespace(projectId)}.svc.cluster.local:8080`;

/** Per-project agent token (DEVVER_SECRET), derived so the backend never has to look it up. */
export const agentToken = (masterSecret: string, projectId: string): string =>
  createHmac('sha256', masterSecret).update(projectId).digest('hex');

// Relative to kubernetes-cluster/<org>/<env>/ (infra convention). app is synced by
// ESO into the git and code service pods, services/* into each image service's, registries into their
// pull Secret; deployments/* and secrets/* are read only by the backend.
export const vaultPaths = {
  agent: (projectId: string) => `clients/${projectNamespace(projectId)}/app`,
  service: (projectId: string, name: string) =>
    `clients/${projectNamespace(projectId)}/services/${name}`,
  secret: (projectId: string, name: string) =>
    `clients/${projectNamespace(projectId)}/secrets/${name}`,
  registries: (projectId: string) =>
    `clients/${projectNamespace(projectId)}/registries`,
  deployment: (projectId: string, deploymentId: string) =>
    `clients/${projectNamespace(projectId)}/deployments/${deploymentId}`,
};
