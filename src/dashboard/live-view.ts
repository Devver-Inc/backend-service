import { currentDeployments } from 'src/deploy-agent/_utils/functions/current-deployments.function';
import { serviceKey } from './metric-queries';
import type {
  AlertDto,
  DeploymentLiveDto,
  ProjectUsageDto,
  ServiceLiveDto,
  State,
  UsedDto,
} from './_utils/dto/dashboard.dto';
import type { DeploymentLean } from 'src/deploy-agent/deploy-agent.repository';
import type { ServiceLean } from 'src/projects/services.repository';
import { Size } from 'src/projects/project.types';
import { PROJECT_QUOTAS, projectUsage } from 'src/projects/sizes';
import type {
  DeploymentMetrics,
  LiveMetrics,
  ServiceMetrics,
} from './live-metrics.service';

const MI = 1024 ** 2;
const GI = 1024 ** 3;
const STARTING_MS = 10 * 60_000;

const MEMORY_HIGH = 0.9;
const DISK_HIGH = 0.85;
const RESTARTS_HIGH = 3;
const ERRORS_HIGH = 0.05;
// Below, one failed request would be an alert.
const ERRORS_MIN_PER_MINUTE = 5;
const OLD_DEPLOYMENTS_FROM = 0.7;
const OLD_DEPLOYMENTS_MIN_MI = 100;

const round = (value: number, digits = 0): number =>
  Number(value.toFixed(digits));

const usedOf = (memory?: number, cpu?: number): UsedDto => ({
  memoryMi: memory === undefined ? null : round(memory / MI),
  cpuMillis: cpu === undefined ? null : round(cpu * 1000),
});

/** Ours is taken off: only what the project runs counts. */
const without = (total?: number, ours = 0): number | undefined =>
  total === undefined ? undefined : Math.max(0, total - ours);

const deploymentState = (
  deployment: DeploymentLean,
  live: LiveMetrics | undefined,
  own?: DeploymentMetrics,
  service?: ServiceMetrics,
): State => {
  if (deployment.stopped) return 'stopped';
  if (!live) return 'unknown';
  if (own?.up !== undefined) return own.up ? 'up' : 'down';
  // Its agent answers without it: started since the last scrape.
  if (service?.agentMemory !== undefined) return 'starting';
  // The pod runs, but nothing reads its agent.
  return service?.ready ? 'unknown' : 'down';
};

const imageState = (
  service: ServiceLean,
  live: LiveMetrics | undefined,
  metrics: ServiceMetrics | undefined,
  now: number,
): State => {
  if (!live?.podsReported) return 'unknown';
  if (metrics?.ready) return 'up';
  return now - service.updatedAt.getTime() < STARTING_MS ? 'starting' : 'down';
};

export interface LiveView {
  state: State;
  usage: ProjectUsageDto;
  services: ServiceLiveDto[];
  deployments: DeploymentLiveDto[];
  alerts: AlertDto[];
}

export const liveView = (
  size: Size,
  services: ServiceLean[],
  ready: DeploymentLean[],
  live: LiveMetrics | undefined,
  now = Date.now(),
): LiveView => {
  const current = new Set(currentDeployments(ready).map((d) => d.deploymentId));
  const metricsOf = (projectId: string, name: string) =>
    live?.services.get(serviceKey(projectId, name));

  const deployments = ready.map((d): DeploymentLiveDto => {
    const own = live?.deployments.get(d.deploymentId);
    return {
      deploymentId: d.deploymentId,
      service: d.serviceName,
      branch: d.branch ?? null,
      displayName: d.displayName ?? null,
      current: current.has(d.deploymentId),
      state: deploymentState(
        d,
        live,
        own,
        metricsOf(d.projectId, d.serviceName),
      ),
      used: usedOf(own?.memory, own?.cpu),
    };
  });

  const alerts: AlertDto[] = [];
  const views = services.map((service): ServiceLiveDto => {
    const { name } = service;
    const metrics = metricsOf(service.projectId, name);
    const own = deployments.filter((d) => d.service === name);
    const state = service.image
      ? imageState(service, live, metrics, now)
      : codeState(own);
    const reserved = projectUsage([service]);
    const used = usedOf(
      without(metrics?.memory, metrics?.agentMemory),
      without(metrics?.cpu, metrics?.agentCpu),
    );
    const diskUsedGi =
      service.image || metrics?.disk === undefined
        ? null
        : round(metrics.disk / GI, 1);
    const requestsPerMinute = (metrics?.requests ?? 0) * 60;
    const errorRate = metrics?.requests
      ? (metrics.errors ?? 0) / metrics.requests
      : 0;

    const alert = (
      code: AlertDto['code'],
      severity: AlertDto['severity'],
      value: number | null = null,
      deploymentIds?: string[],
    ) =>
      alerts.push({
        code,
        severity,
        service: name,
        value,
        ...(deploymentIds && { deploymentIds }),
      });
    if (state === 'down') alert('SERVICE_DOWN', 'critical');
    const memoryShare = (used.memoryMi ?? 0) / reserved.memoryMi;
    if (memoryShare >= MEMORY_HIGH) {
      alert('MEMORY_HIGH', 'critical', round(memoryShare, 2));
    }
    const diskShare =
      diskUsedGi && reserved.diskGi ? diskUsedGi / reserved.diskGi : 0;
    if (diskShare >= DISK_HIGH) {
      alert('DISK_HIGH', 'critical', round(diskShare, 2));
    }
    const restarts = service.image
      ? (metrics?.restarts ?? 0)
      : Math.max(
          0,
          ...own.map(
            (d) => live?.deployments.get(d.deploymentId)?.restarts ?? 0,
          ),
        );
    if (round(restarts) >= RESTARTS_HIGH) {
      alert('RESTARTS', 'warning', round(restarts));
    }
    if (
      errorRate >= ERRORS_HIGH &&
      requestsPerMinute >= ERRORS_MIN_PER_MINUTE
    ) {
      alert('ERRORS_HIGH', 'warning', round(errorRate, 2));
    }
    const old = own.filter((d) => d.branch && !d.current && d.state === 'up');
    const oldMi = old.reduce((sum, d) => sum + (d.used.memoryMi ?? 0), 0);
    if (
      memoryShare >= OLD_DEPLOYMENTS_FROM &&
      oldMi >= OLD_DEPLOYMENTS_MIN_MI
    ) {
      alert(
        'OLD_DEPLOYMENTS',
        'warning',
        oldMi,
        old.map((d) => d.deploymentId),
      );
    }

    const network =
      metrics?.received === undefined && metrics?.sent === undefined
        ? null
        : round((metrics.received ?? 0) + (metrics.sent ?? 0));
    return {
      name,
      kind: service.image ? 'image' : 'code',
      size: service.size,
      state,
      used,
      reserved,
      diskUsedGi,
      traffic:
        metrics?.requests === undefined
          ? null
          : {
              requestsPerMinute: round(requestsPerMinute, 1),
              errorRate: round(errorRate, 4),
              p95Ms:
                metrics.p95 === undefined ? null : round(metrics.p95 * 1000),
            },
      networkBytesPerSecond: network,
    };
  });

  const total = (field: keyof UsedDto): number | null =>
    live && views.some(({ used }) => used[field] !== null)
      ? views.reduce((sum, { used }) => sum + (used[field] ?? 0), 0)
      : null;
  return {
    state: projectState(views.map((view) => view.state)),
    usage: {
      used: { memoryMi: total('memoryMi'), cpuMillis: total('cpuMillis') },
      reserved: projectUsage(services),
      quota: PROJECT_QUOTAS[size],
    },
    services: views,
    deployments,
    alerts,
  };
};

/** `main` speaks for its service; without it, the best of the others does. */
const codeState = (deployments: DeploymentLiveDto[]): State => {
  if (!deployments.length) return 'empty';
  const main = deployments.find((d) => d.current && d.branch === 'main');
  if (main) return main.state;
  const states = deployments.map((d) => d.state);
  return (
    (['up', 'starting', 'unknown', 'down'] as const).find((state) =>
      states.includes(state),
    ) ?? 'stopped'
  );
};

const projectState = (states: State[]): State =>
  (['down', 'unknown', 'starting', 'up', 'stopped'] as const).find((state) =>
    states.includes(state),
  ) ?? 'empty';
