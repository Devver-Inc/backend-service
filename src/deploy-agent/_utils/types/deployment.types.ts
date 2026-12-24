import { ServiceConfig } from './agent.types';

export type DeploymentRecordStatus = 'preparing' | 'ready' | 'failed';

export interface NewDeploymentData {
  projectId: string;
  organizationId: string;
  repo: string;
  commit: string;
  parentDeploymentId: string | null;
  secondParentDeploymentId: string | null;
  serviceName: string;
  deploymentId: string;
  host: string;
  service: ServiceConfig;
  branch?: string | null;
}
