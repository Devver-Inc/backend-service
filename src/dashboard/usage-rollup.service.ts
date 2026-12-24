import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import { branchHost } from 'src/deploy-agent/_utils/functions/branch-host.function';
import { DeployAgentRepository } from 'src/deploy-agent/deploy-agent.repository';
import { ServicesRepository } from 'src/projects/services.repository';
import {
  namespaces,
  podQueries,
  ServiceIndex,
  serviceKey,
  trafficQueries,
} from './metric-queries';
import { PrometheusRequests, Sample } from './prometheus.requests';
import { UsageHour } from './usage-hour.schema';
import { UsageHoursRepository } from './usage-hours.repository';

const HOUR_MS = 3600_000;
const CHECK_MS = 5 * 60_000;
// Prometheus keeps ten days.
const MAX_CATCH_UP_HOURS = 9 * 24;
// The cluster's scrape interval (kube-prometheus-stack values).
const SAMPLES_PER_HOUR = 120;
const GI = 1024 ** 3;
export const MAIN_BRANCH = 'main';

/** Samples of one hour. */
export interface UpSamples {
  up: number;
  /** With a value, up or down. */
  seen: number;
  stopped: number;
  /** Taken by Prometheus itself: nothing is known of the rest. */
  observed: number;
}

/**
 * Minutes up, out of the minutes it should have been. `known`: it already ran
 * the hour before and is still wanted, so a missing sample means it was down.
 */
export const availabilityOf = (
  { up, seen, stopped, observed }: UpSamples,
  known: boolean,
): { upMinutes: number; expectedMinutes: number } => {
  const wanted = Math.max(0, Math.min(observed, SAMPLES_PER_HOUR) - stopped);
  // One or two samples are lost at the edges of an hour or of a scrape.
  const expected = known && wanted - seen > 2 ? wanted : seen;
  const minutes = (samples: number) =>
    Math.min(60, (samples * 60) / SAMPLES_PER_HOUR);
  return { upMinutes: minutes(up), expectedMinutes: minutes(expected) };
};

const byKey = (
  samples: Sample[],
  keyOf: (labels: Record<string, string>) => string | undefined,
): Map<string, number> => {
  const totals = new Map<string, number>();
  for (const { labels, value } of samples) {
    const key = keyOf(labels);
    if (key) totals.set(key, (totals.get(key) ?? 0) + value);
  }
  return totals;
};

@Injectable()
export class UsageRollupService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(UsageRollupService.name);
  private readonly previewDomain: string;
  private timer?: NodeJS.Timeout;
  private next?: number;
  private running = false;

  constructor(
    private readonly prometheus: PrometheusRequests,
    private readonly usageHours: UsageHoursRepository,
    private readonly services: ServicesRepository,
    private readonly deployments: DeployAgentRepository,
    configService: ConfigService<EnvironmentVariables, true>,
  ) {
    this.previewDomain = `preview.${configService.get('DEPLOY_AGENT').K8S_BASE_DOMAIN}`;
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.catchUp(), CHECK_MS);
    void this.catchUp();
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  /** Stores each hour that ended since the last one stored; a failed one is tried again later. */
  catchUp = async (now = Date.now()): Promise<void> => {
    if (this.running) return;
    this.running = true;
    try {
      // A minute late, for the last samples to be there.
      const end = Math.floor((now - 60_000) / HOUR_MS) * HOUR_MS;
      if (this.next === undefined) {
        const latest = await this.usageHours.latestHour();
        this.next = latest ? latest.getTime() + HOUR_MS : end - HOUR_MS;
      }
      this.next = Math.max(this.next, end - MAX_CATCH_UP_HOURS * HOUR_MS);
      for (; this.next < end; this.next += HOUR_MS) {
        await this.usageHours.save(await this.measure(new Date(this.next)));
      }
    } catch (error) {
      this.logger.warn(
        `Usage not stored yet: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      this.running = false;
    }
  };

  measure = async (hour: Date): Promise<UsageHour[]> => {
    const at = new Date(hour.getTime() + HOUR_MS);
    const query = (promql: string) => this.prometheus.query(promql, at);
    const ns = namespaces();
    const over = (selector: string) => `sum_over_time(${selector}[1h])`;
    const increase = (selector: string) => `increase(${selector}[1h])`;
    const pods = podQueries(ns, over, increase);
    const traffic = trafficQueries(ns, increase);
    const ready = `kube_pod_status_ready{namespace=~"${ns}", condition="true"}`;
    const branch = (metric: string) => `${metric}{namespace=~"${ns}"}`;

    const [observed] = await query('max(count_over_time(up[1h]))');
    if (!observed) return [];
    const [
      [podsObserved],
      services,
      mainDeployments,
      before,
      memory,
      agentMemory,
      cpu,
      agentCpu,
      received,
      sent,
      requests,
      errors,
      podUp,
      podSeen,
      branchUp,
      branchSeen,
      branchStopped,
    ] = await Promise.all([
      query(
        'max(count_over_time(kube_pod_status_ready{condition="true"}[1h]))',
      ),
      this.services.findAll(),
      this.deployments.findReadyOfBranch(MAIN_BRANCH),
      this.usageHours.ofHour(new Date(hour.getTime() - HOUR_MS)),
      query(pods.memory),
      query(pods.agentMemory),
      query(pods.cpu),
      query(pods.agentCpu),
      query(pods.received),
      query(pods.sent),
      query(traffic.requests),
      query(traffic.errors),
      query(`sum by (namespace, pod) (sum_over_time(${ready}[1h]))`),
      query(`sum by (namespace, pod) (count_over_time(${ready}[1h]))`),
      query(`sum by (host) (sum_over_time(${branch('devver_branch_up')}[1h]))`),
      query(
        `sum by (host) (count_over_time(${branch('devver_branch_up')}[1h]))`,
      ),
      query(
        `sum by (host) (count_over_time(${branch('devver_branch_stopped')}[1h]))`,
      ),
    ]);

    const index = new ServiceIndex(services);
    const perService = (samples: Sample[]) => byKey(samples, index.find);
    const perHost = (samples: Sample[]) => byKey(samples, ({ host }) => host);
    const totals = {
      memory: perService(memory),
      agentMemory: perService(agentMemory),
      cpu: perService(cpu),
      agentCpu: perService(agentCpu),
      received: perService(received),
      sent: perService(sent),
      requests: perService(requests),
      errors: perService(errors),
    };
    const images = { up: perService(podUp), seen: perService(podSeen) };
    const code = {
      up: perHost(branchUp),
      seen: perHost(branchSeen),
      stopped: perHost(branchStopped),
    };
    const onMain = new Set(
      mainDeployments.map((d) => serviceKey(d.projectId, d.serviceName)),
    );
    const ranBefore = new Set(
      before
        .filter((usage) => usage.expectedMinutes > 0)
        .map((usage) => serviceKey(usage.projectId, usage.service)),
    );

    return services.map(({ projectId, name, image }) => {
      const key = serviceKey(projectId, name);
      const host = branchHost(MAIN_BRANCH, name, projectId, this.previewDomain);
      const get = (field: keyof typeof totals) => totals[field].get(key) ?? 0;
      const samples = image
        ? {
            up: images.up.get(key) ?? 0,
            seen: images.seen.get(key) ?? 0,
            stopped: 0,
            observed: podsObserved?.value ?? 0,
          }
        : {
            up: code.up.get(host) ?? 0,
            seen: code.seen.get(host) ?? 0,
            stopped: code.stopped.get(host) ?? 0,
            observed: observed.value,
          };
      return {
        projectId,
        service: name,
        hour,
        ...availabilityOf(
          samples,
          ranBefore.has(key) && (!!image || onMain.has(key)),
        ),
        memoryGiHours:
          Math.max(0, get('memory') - get('agentMemory')) /
          SAMPLES_PER_HOUR /
          GI,
        cpuHours: Math.max(0, get('cpu') - get('agentCpu')) / 3600,
        requests: Math.round(get('requests')),
        errorCount: Math.round(get('errors')),
        networkGib: (get('received') + get('sent')) / GI,
      };
    });
  };
}
