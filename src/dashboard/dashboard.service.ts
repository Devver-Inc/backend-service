import { isDeepStrictEqual } from 'node:util';
import { Injectable, Logger, MessageEvent } from '@nestjs/common';
import { interval, merge, Observable } from 'rxjs';
import {
  debounceTime,
  filter,
  finalize,
  map,
  shareReplay,
  startWith,
  switchMap,
} from 'rxjs/operators';
import {
  DeployActivityService,
  RunningDeploy,
} from 'src/deploy-agent/deploy-activity.service';
import { DeployAgentRepository } from 'src/deploy-agent/deploy-agent.repository';
import {
  DeploymentRunLean,
  DeploymentRunsRepository,
} from 'src/deploy-agent/deployment-runs.repository';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { Size } from 'src/projects/project.types';
import { ProjectsService } from 'src/projects/projects.service';
import { ServicesRepository } from 'src/projects/services.repository';
import {
  AvailabilityDto,
  ConsumptionDto,
  DeployingDto,
  LiveDto,
  LiveUpdateDto,
  OrganizationDashboardDto,
  ProjectDashboardDto,
  Range,
  RecentDeployDto,
  UsedDto,
} from './_utils/dto/dashboard.dto';
import {
  incidentsOf,
  seriesFromHours,
  seriesFromMetrics,
} from './history-view';
import { LiveMetricsService } from './live-metrics.service';
import { liveView } from './live-view';
import {
  namespaces,
  podQueries,
  ServiceIndex,
  ServiceRef,
  trafficQueries,
} from './metric-queries';
import { PrometheusRequests } from './prometheus.requests';
import { UsageHoursRepository, UsageTotals } from './usage-hours.repository';

const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const RANGE_MS: Record<Range, number> = {
  '24h': DAY_MS,
  '7d': 7 * DAY_MS,
  '30d': 30 * DAY_MS,
};
const STEP_SECONDS = 15 * 60;
const RECENT_DEPLOYS = 10;
const MAX_DOWN_HOURS = 200;
const POLLING_INTERVAL_MS = 15_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

const share = (totals?: UsageTotals): number | null =>
  totals?.expectedMinutes
    ? Number((totals.upMinutes / totals.expectedMinutes).toFixed(5))
    : null;

const add = (all: UsageTotals[]): UsageTotals | undefined =>
  all.length
    ? all.reduce((sum, one) => ({
        upMinutes: sum.upMinutes + one.upMinutes,
        expectedMinutes: sum.expectedMinutes + one.expectedMinutes,
        memoryGiHours: sum.memoryGiHours + one.memoryGiHours,
        cpuHours: sum.cpuHours + one.cpuHours,
        requests: sum.requests + one.requests,
        errorCount: sum.errorCount + one.errorCount,
        networkGib: sum.networkGib + one.networkGib,
      }))
    : undefined;

const consumption = (totals?: UsageTotals): ConsumptionDto => ({
  memoryGiHours: Number((totals?.memoryGiHours ?? 0).toFixed(2)),
  cpuHours: Number((totals?.cpuHours ?? 0).toFixed(2)),
  requests: totals?.requests ?? 0,
  networkGib: Number((totals?.networkGib ?? 0).toFixed(3)),
});

const startOfMonth = (now: Date): Date =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

const toDeploying = (deploy: RunningDeploy): DeployingDto => ({
  deploymentId: deploy.deploymentId,
  service: deploy.serviceName,
  branch: deploy.branch,
  amended: deploy.amended,
  stage: deploy.stage,
  startedAt: deploy.startedAt,
});

const toRecentDeploy = (run: DeploymentRunLean): RecentDeployDto => ({
  deploymentId: run.deploymentId,
  service: run.serviceName,
  branch: run.branch ?? null,
  commit: run.commit,
  amended: run.amended,
  succeeded: run.succeeded,
  failedStage: run.stage ?? null,
  code: run.code ?? null,
  durationMs: run.durationMs,
  phases: run.phases ?? {},
  startedAt: run.startedAt,
});

@Injectable()
export class DashboardService {
  private readonly logger = new Logger(DashboardService.name);
  private readonly streams = new Map<string, Observable<MessageEvent>>();

  constructor(
    private readonly projects: ProjectsService,
    private readonly services: ServicesRepository,
    private readonly deployments: DeployAgentRepository,
    private readonly runs: DeploymentRunsRepository,
    private readonly activity: DeployActivityService,
    private readonly metrics: LiveMetricsService,
    private readonly prometheus: PrometheusRequests,
    private readonly usageHours: UsageHoursRepository,
  ) {}

  organization = async (
    user: LogtoUserWithOrganizations,
  ): Promise<OrganizationDashboardDto> => {
    const now = new Date();
    const projects = await this.projects.listAccessible(user);
    const ids = projects.map((project) => project._id.toString());
    const services = await this.services.findByProjects(ids);
    const [ready, live, month, last30d, lastRuns] = await Promise.all([
      this.deployments.findReadyOfProjects(ids),
      this.metrics.read(services),
      this.usageHours.byProject(ids, startOfMonth(now)),
      this.usageHours.byProject(ids, new Date(now.getTime() - 30 * DAY_MS)),
      this.runs.latestOf(ids),
    ]);
    const summaries = projects.map((project) => {
      const id = project._id.toString();
      const { state, usage, alerts } = liveView(
        project.size,
        services.filter((service) => service.projectId === id),
        ready.filter((deployment) => deployment.projectId === id),
        live,
      );
      const lastRun = lastRuns.get(id);
      return {
        id,
        name: project.name,
        size: project.size,
        state,
        usage,
        availability30d: share(last30d.get(id)),
        alerts,
        deploying: this.activity.inProgress(id).map(toDeploying),
        lastDeploy: lastRun ? toRecentDeploy(lastRun) : null,
      };
    });
    const total = (field: keyof UsedDto): number | null =>
      live
        ? summaries.reduce(
            (sum, { usage }) => sum + (usage.used[field] ?? 0),
            0,
          )
        : null;
    return {
      generatedAt: now,
      metricsAvailable: !!live,
      used: { memoryMi: total('memoryMi'), cpuMillis: total('cpuMillis') },
      month: consumption(add([...month.values()])),
      projects: summaries,
    };
  };

  project = async (
    projectId: string,
    range: Range,
    user: LogtoUserWithOrganizations,
  ): Promise<ProjectDashboardDto> => {
    const { size } = await this.projects.assertProjectAccess(projectId, user);
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const since = ago(RANGE_MS[range]);
    const services = await this.services.findByProject(projectId);
    const [
      { live, metricsAvailable },
      day,
      week,
      month30,
      month,
      down,
      deploys,
      series,
    ] = await Promise.all([
      this.live(projectId, size),
      this.usageHours.byService(projectId, ago(DAY_MS)),
      this.usageHours.byService(projectId, ago(7 * DAY_MS)),
      this.usageHours.byService(projectId, ago(30 * DAY_MS)),
      this.usageHours.byService(projectId, startOfMonth(now)),
      this.usageHours.downHours(projectId, since, MAX_DOWN_HOURS),
      this.runs.stats(projectId, since),
      this.series(projectId, services, range, since, now),
    ]);
    const names = services.map(({ name }) => name);
    const availability = (service: string | null): AvailabilityDto => {
      const of = (totals: Map<string, UsageTotals>) =>
        share(
          service
            ? totals.get(service)
            : add(names.flatMap((name) => totals.get(name) ?? [])),
        );
      return {
        service,
        last24h: of(day),
        last7d: of(week),
        last30d: of(month30),
      };
    };
    return {
      generatedAt: now,
      range,
      metricsAvailable,
      ...live,
      availability: [null, ...names].map(availability),
      incidents: incidentsOf(
        down.filter((hour) => names.includes(hour.service)),
      ),
      series,
      month: consumption(add([...month.values()])),
      deploys,
    };
  };

  /** Shared by everyone who looks at the project; asks nothing when nobody does. */
  watch = async (
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<Observable<MessageEvent>> => {
    await this.projects.assertProjectAccess(projectId, user);
    const existing = this.streams.get(projectId);
    if (existing) return existing;

    const state$ = merge(
      interval(POLLING_INTERVAL_MS),
      this.activity.changes.pipe(
        filter((changed) => changed === projectId),
        debounceTime(100),
      ),
    ).pipe(
      startWith(0),
      switchMap(async () => {
        try {
          const { size } = await this.projects.findProjectById(projectId);
          return (await this.live(projectId, size)).live;
        } catch (error) {
          this.logger.warn(
            `Dashboard of ${projectId}: ${error instanceof Error ? error.message : String(error)}`,
          );
          return undefined;
        }
      }),
      filter((live): live is LiveDto => !!live),
      finalize(() => this.streams.delete(projectId)),
      shareReplay({ bufferSize: 1, refCount: true }),
    );
    const heartbeat$ = interval(HEARTBEAT_INTERVAL_MS).pipe(
      map((): MessageEvent => ({ type: 'ping', data: '' })),
    );
    // Each viewer gets everything first, then only what changed since.
    const stream$ = new Observable<MessageEvent>((viewer) => {
      let previous: Partial<LiveDto> = {};
      const updates$ = state$.pipe(
        map((live) => {
          const update = changedFields(previous, live);
          previous = live;
          return update;
        }),
        filter((update) => Object.keys(update).length > 0),
        map((data): MessageEvent => ({ data })),
      );
      return merge(updates$, heartbeat$).subscribe(viewer);
    });
    this.streams.set(projectId, stream$);
    return stream$;
  };

  private live = async (
    projectId: string,
    size: Size,
  ): Promise<{ live: LiveDto; metricsAvailable: boolean }> => {
    const services = await this.services.findByProject(projectId);
    const [ready, metrics, recent] = await Promise.all([
      this.deployments.findDeployments({ projectId, status: 'ready' }),
      this.metrics.read(services),
      this.runs.recent(projectId, RECENT_DEPLOYS),
    ]);
    return {
      metricsAvailable: !!metrics,
      live: {
        ...liveView(size, services, ready, metrics),
        deploying: this.activity.inProgress(projectId).map(toDeploying),
        recentDeploys: recent.map(toRecentDeploy),
      },
    };
  };

  private series = async (
    projectId: string,
    services: ServiceRef[],
    range: Range,
    since: Date,
    now: Date,
  ) => {
    if (range === '24h' && services.length) {
      try {
        const ns = namespaces([projectId]);
        const step = `${STEP_SECONDS}s`;
        const pods = podQueries(
          ns,
          (selector) => `avg_over_time(${selector}[${step}])`,
          (selector) => `rate(${selector}[${step}])`,
        );
        const traffic = trafficQueries(
          ns,
          (selector) => `increase(${selector}[${step}])`,
        );
        // On the quarter hour, so a refresh moves no point.
        const aligned = (date: Date) =>
          new Date(
            Math.floor(date.getTime() / STEP_SECONDS / 1000) *
              STEP_SECONDS *
              1000,
          );
        const read = (query: string) =>
          this.prometheus.range(
            query,
            aligned(since),
            aligned(now),
            STEP_SECONDS,
          );
        const [memory, agentMemory, cpu, agentCpu, requests, errors] =
          await Promise.all(
            [
              pods.memory,
              pods.agentMemory,
              pods.cpu,
              pods.agentCpu,
              traffic.requests,
              traffic.errors,
            ].map(read),
          );
        return seriesFromMetrics(services, new ServiceIndex(services), {
          memory,
          agentMemory,
          cpu,
          agentCpu,
          requests,
          errors,
        });
      } catch (error) {
        this.logger.warn(
          `Charts of ${projectId} from the hourly history: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return seriesFromHours(
      services,
      await this.usageHours.series(
        projectId,
        since,
        range === '30d' ? 'day' : 'hour',
      ),
    );
  };
}

export const changedFields = (
  previous: Partial<LiveDto>,
  live: LiveDto,
): LiveUpdateDto =>
  Object.fromEntries(
    Object.entries(live).filter(
      ([field, value]) =>
        !isDeepStrictEqual(previous[field as keyof LiveDto], value),
    ),
  );
