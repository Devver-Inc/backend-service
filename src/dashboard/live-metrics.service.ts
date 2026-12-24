import { Injectable, Logger } from '@nestjs/common';
import {
  namespaces,
  podQueries,
  ServiceIndex,
  ServiceRef,
  trafficQueries,
} from './metric-queries';
import { PrometheusRequests, Sample } from './prometheus.requests';

const CACHE_MS = 10_000;

export interface ServiceMetrics {
  memory?: number;
  agentMemory?: number;
  cpu?: number;
  agentCpu?: number;
  received?: number;
  sent?: number;
  requests?: number;
  errors?: number;
  p95?: number;
  disk?: number;
  ready?: number;
  restarts?: number;
}

export interface DeploymentMetrics {
  up?: number;
  memory?: number;
  cpu?: number;
  restarts?: number;
}

export interface LiveMetrics {
  /** By `serviceKey`. */
  services: Map<string, ServiceMetrics>;
  /** By deployment id. */
  deployments: Map<string, DeploymentMetrics>;
  /** Without it, a pod nobody reports is not a pod that is down. */
  podsReported: boolean;
}

const collect = <T extends object>(
  results: Record<string, Sample[]>,
  keyOf: (sample: Sample) => string | undefined,
): Map<string, T> => {
  const all = new Map<string, Record<string, number>>();
  for (const [field, samples] of Object.entries(results)) {
    for (const sample of samples) {
      const key = keyOf(sample);
      if (!key) continue;
      const entry = all.get(key) ?? {};
      // An image service with two public ports is two Traefik services.
      entry[field] =
        field === 'p95'
          ? Math.max(entry[field] ?? 0, sample.value)
          : (entry[field] ?? 0) + sample.value;
      all.set(key, entry);
    }
  }
  return all as Map<string, T>;
};

@Injectable()
export class LiveMetricsService {
  private readonly logger = new Logger(LiveMetricsService.name);
  private readonly cache = new Map<
    string,
    { until: number; metrics: Promise<LiveMetrics | undefined> }
  >();

  constructor(private readonly prometheus: PrometheusRequests) {}

  /** undefined: Prometheus does not answer; the rest of the page still does. */
  read = (services: ServiceRef[]): Promise<LiveMetrics | undefined> => {
    const now = Date.now();
    for (const [key, { until }] of this.cache) {
      if (until <= now) this.cache.delete(key);
    }
    const key = services
      .map(({ projectId, name }) => `${projectId}/${name}`)
      .sort()
      .join();
    const cached = this.cache.get(key);
    if (cached) return cached.metrics;
    const metrics = this.query(services).catch((error: unknown) => {
      this.logger.warn(
        `No metrics: ${error instanceof Error ? error.message : String(error)}`,
      );
      return undefined;
    });
    this.cache.set(key, { until: now + CACHE_MS, metrics });
    return metrics;
  };

  private query = async (services: ServiceRef[]): Promise<LiveMetrics> => {
    if (!services.length)
      return {
        services: new Map(),
        deployments: new Map(),
        podsReported: false,
      };
    const ns = namespaces([...new Set(services.map((s) => s.projectId))]);
    const rate = (selector: string) => `rate(${selector}[2m])`;
    const pod = `namespace=~"${ns}"`;
    const index = new ServiceIndex(services);
    const [byService, byDeployment, pods] = await Promise.all([
      this.all({
        ...podQueries(ns, (selector) => selector, rate),
        ...trafficQueries(ns, (selector) => `rate(${selector}[5m])`),
        p95: `histogram_quantile(0.95, sum by (service, le) (rate(traefik_service_request_duration_seconds_bucket{service=~"${ns}-.*"}[5m])))`,
        disk: `max by (namespace, pod) (devver_service_disk_bytes{${pod}})`,
        ready: `max by (namespace, pod) (kube_pod_status_ready{${pod}, condition="true"})`,
        restarts: `sum by (namespace, pod) (increase(kube_pod_container_status_restarts_total{${pod}}[1h]))`,
      }),
      this.all({
        up: `max by (deployment) (devver_deployment_up{${pod}})`,
        memory: `max by (deployment) (devver_deployment_memory_bytes{${pod}})`,
        cpu: `max by (deployment) (rate(devver_deployment_cpu_seconds_total{${pod}}[2m]))`,
        restarts: `max by (deployment) (changes(devver_deployment_start_time_seconds{${pod}}[1h]))`,
      }),
      this.prometheus.query('count(kube_pod_status_ready)'),
    ]);
    return {
      services: collect(byService, ({ labels }) => index.find(labels)),
      deployments: collect(byDeployment, ({ labels }) => labels.deployment),
      podsReported: pods.length > 0,
    };
  };

  private all = async (
    queries: Record<string, string>,
  ): Promise<Record<string, Sample[]>> =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(queries).map(
          async ([name, query]) =>
            [name, await this.prometheus.query(query)] as const,
        ),
      ),
    );
}
