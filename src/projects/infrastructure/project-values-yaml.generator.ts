import { Injectable } from '@nestjs/common';
import { dump } from 'js-yaml';
import { Size } from '../project.types';
import {
  AGENT_MEMORY_MI,
  CPU_BURST,
  GIT_REQUESTS,
  GIT_USAGE,
  PROJECT_QUOTAS,
  SERVICE_SIZES,
} from '../sizes';
import { DEFAULT_STORAGE_CLASS } from './deployment.constants';

/**
 * The project's namespace and its git pod.
 * Non-secret values only. DEVVER_SECRET comes from Vault (vaultPaths.agent)
 * through the chart's ExternalSecret.
 */
@Injectable()
export class ProjectValuesYamlGenerator {
  generateAppValues(
    project: {
      id: string;
      name: string;
      size: Size;
    },
    organization: { id: string; name: string },
  ): string {
    const quota = PROJECT_QUOTAS[project.size];
    const { memoryMi, cpuMillis, diskGi } = GIT_USAGE;
    // As many agents as the project can hold services, all of the smallest size.
    const agentsMi =
      (quota.memoryMi / SERVICE_SIZES.s.memoryMi) * AGENT_MEMORY_MI;

    return dump({
      // organization.domain comes from the ApplicationSet (the cluster's domain).
      organization: { id: organization.id, name: organization.name },
      project: { id: project.id, name: project.name },
      imagePullSecrets: [{ name: 'ghcr-secret' }],
      container: {
        port: 80,
        type: 'app',
        command: [],
        args: [],
        env: {
          DEVVER_PROJECT_ID: project.id,
        },
      },
      // ResourceQuota of the namespace: the project's size plus what is ours.
      quota: {
        memory: `${quota.memoryMi + memoryMi + agentsMi}Mi`,
        cpu: `${quota.cpuMillis + cpuMillis}m`,
        storage: `${quota.diskGi + diskGi}Gi`,
      },
      resources: {
        requests: {
          memory: `${GIT_REQUESTS.memoryMi}Mi`,
          cpu: `${GIT_REQUESTS.cpuMillis}m`,
        },
        limits: { memory: `${memoryMi}Mi`, cpu: `${cpuMillis * CPU_BURST}m` },
      },
      persistence: {
        enabled: true,
        app: {
          size: `${diskGi}Gi`,
          mountPath: '/app',
          storageClass: DEFAULT_STORAGE_CLASS,
        },
      },
      replicaCount: 1,
      ports: { http: 80, https: 443 },
      labels: {},
      annotations: {},
    });
  }
}
