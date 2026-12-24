import { Injectable } from '@nestjs/common';
import { dump } from 'js-yaml';
import { Size } from '../project.types';
import { AGENT_USAGE, CPU_BURST, PROJECT_QUOTAS } from '../sizes';
import { DEFAULT_STORAGE_CLASS } from './deployment.constants';

export interface AgentValuesConfig {
  previewDomain: string;
  backendUrl: string;
}

/**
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
    config: AgentValuesConfig,
  ): string {
    const quota = PROJECT_QUOTAS[project.size];
    const { memoryMi, cpuMillis } = AGENT_USAGE;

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
          DEVVER_ORGANIZATION_ID: organization.id,
          DEVVER_PREVIEW_DOMAIN: config.previewDomain,
          DEVVER_WIDGET_URL:
            'https://cdn.jsdelivr.net/gh/Devver-Inc/overlay@dev/public/devver-overlay.iife.js', // TODO: change to main when ready
          DEVVER_BACKEND_URL: config.backendUrl,
        },
      },
      // ResourceQuota of the namespace.
      quota: {
        memory: `${quota.memoryMi}Mi`,
        cpu: `${quota.cpuMillis}m`,
        storage: `${quota.diskGi}Gi`,
      },
      resources: {
        requests: { memory: `${memoryMi / 2}Mi`, cpu: `${cpuMillis}m` },
        limits: { memory: `${memoryMi}Mi`, cpu: `${cpuMillis * CPU_BURST}m` },
      },
      persistence: {
        enabled: true,
        app: {
          size: '5Gi',
          mountPath: '/app',
          storageClass: DEFAULT_STORAGE_CLASS,
        },
        root: {
          size: '5Gi',
          mountPath: '/root',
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
