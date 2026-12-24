import { HttpStatus, Injectable, Logger, MessageEvent } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { interval, merge, Observable } from 'rxjs';
import {
  distinctUntilChanged,
  filter,
  finalize,
  map,
  shareReplay,
  startWith,
  switchMap,
} from 'rxjs/operators';
import { ArgoCdRequests } from './argocd.requests';
import {
  ArgoApplicationDeploymentStatus,
  ArgoDeploymentStatusEvent,
} from './_utils/types/argocd.types';
import {
  ArgoHealthStatus,
  ArgoSyncStatus,
} from './_utils/constants/argocd.constants';
import { DeployAgentService } from 'src/deploy-agent/deploy-agent.service';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { ServicesService } from 'src/projects/services.service';
import { projectNamespace } from 'src/_utils/functions/project-keys.function';

interface ServiceApp {
  appName: string;
  name: string;
}

const POLLING_INTERVAL_MS = 5_000;
const HEARTBEAT_INTERVAL_MS = 30_000;

@Injectable()
export class ArgoCdSseService {
  private readonly logger = new Logger(ArgoCdSseService.name);
  private readonly streams = new Map<string, Observable<MessageEvent>>();

  constructor(
    private readonly argoCdRequests: ArgoCdRequests,
    private readonly deployAgentService: DeployAgentService,
    private readonly servicesService: ServicesService,
  ) {}

  async getStatusByProject(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<ArgoDeploymentStatusEvent> {
    const appName = await this.deployAgentService.getArgoAppName(
      projectId,
      user,
    );
    const probe = this.buildProbe(projectId);
    return this.getCurrentStatus(projectId, appName, probe);
  }

  async watchStatusByProject(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<Observable<MessageEvent>> {
    const appName = await this.deployAgentService.getArgoAppName(
      projectId,
      user,
    );
    const probe = this.buildProbe(projectId);
    return this.watchStatus(projectId, appName, probe);
  }

  // Bound to the project only: the stream is shared by every subscriber.
  private buildProbe(projectId: string): () => Promise<boolean> {
    return () => this.deployAgentService.isAgentHealthy(projectId);
  }

  private getCurrentStatus = async (
    projectId: string,
    appName: string,
    probe?: () => Promise<boolean>,
  ): Promise<ArgoDeploymentStatusEvent> => {
    const [application, services] = await Promise.all([
      this.argoCdRequests
        .getApplicationStatus(appName)
        .then((app) => this.toApplicationStatus(app, 'application')),
      // Read each time: a service may be added while someone watches.
      this.serviceApps(projectId).then((apps) =>
        Promise.all(
          apps.map((app) =>
            this.getOptionalApplicationStatus(app.appName, app.name),
          ),
        ),
      ),
    ]);
    const applications = [application, ...services];

    const healthStatus = this.resolveHealthStatus(
      applications.map((item) => item.healthStatus),
    );
    const syncStatus = this.resolveSyncStatus(
      applications.map((item) => item.syncStatus),
    );

    const podReady =
      healthStatus === ArgoHealthStatus.Healthy &&
      syncStatus === ArgoSyncStatus.Synced &&
      probe
        ? await probe()
        : false;

    return {
      appName,
      healthStatus,
      syncStatus,
      operationPhase: application.operationPhase,
      operationMessage: application.operationMessage,
      timestamp: new Date().toISOString(),
      podReady,
      applications,
    };
  };

  private watchStatus(
    projectId: string,
    appName: string,
    probe?: () => Promise<boolean>,
  ): Observable<MessageEvent> {
    const existing = this.streams.get(appName);
    if (existing) return existing;

    const status$ = interval(POLLING_INTERVAL_MS).pipe(
      startWith(0),
      switchMap(() =>
        this.getCurrentStatus(projectId, appName, probe).catch((err) => {
          this.logger.warn(
            `Failed to fetch ArgoCD status for "${appName}": ${err instanceof Error ? err.message : String(err)}`,
          );
          return null;
        }),
      ),

      distinctUntilChanged(
        (prev, curr) =>
          prev?.healthStatus === curr?.healthStatus &&
          prev?.syncStatus === curr?.syncStatus &&
          prev?.operationPhase === curr?.operationPhase &&
          prev?.podReady === curr?.podReady &&
          JSON.stringify(prev?.applications) ===
            JSON.stringify(curr?.applications),
      ),
      filter((event): event is ArgoDeploymentStatusEvent => event !== null),
      map((event): MessageEvent => ({ data: event })),
      finalize(() => this.streams.delete(appName)),
      // Someone who joins later gets the current status, not only the next change.
      shareReplay({ bufferSize: 1, refCount: true }),
    );

    const heartbeat$ = interval(HEARTBEAT_INTERVAL_MS).pipe(
      map((): MessageEvent => ({ type: 'ping', data: '' })),
    );

    const stream$ = merge(status$, heartbeat$);

    this.streams.set(appName, stream$);

    return stream$;
  }

  private async serviceApps(projectId: string): Promise<ServiceApp[]> {
    const services = await this.servicesService.manifests(projectId);
    return services.map(({ name, manifest }) => ({
      appName: `${projectNamespace(projectId)}-${manifest}`,
      name,
    }));
  }

  private toApplicationStatus(
    app: Awaited<ReturnType<ArgoCdRequests['getApplicationStatus']>>,
    type: string,
  ): ArgoApplicationDeploymentStatus {
    return {
      appName: app.metadata.name,
      type,
      healthStatus: app.status.health.status,
      syncStatus: app.status.sync.status,
      operationPhase: app.status.operationState?.phase,
      operationMessage: app.status.operationState?.message,
    };
  }

  private async getOptionalApplicationStatus(
    appName: string,
    type: string,
  ): Promise<ArgoApplicationDeploymentStatus> {
    try {
      return this.toApplicationStatus(
        await this.argoCdRequests.getApplicationStatus(appName),
        type,
      );
    } catch (err) {
      if (!isAxiosError(err) || err.response?.status !== HttpStatus.NOT_FOUND) {
        throw err;
      }

      return {
        appName,
        type,
        healthStatus: 'Unknown',
        syncStatus: 'Unknown',
        operationPhase: undefined,
        operationMessage:
          err instanceof Error ? err.message : 'Failed to fetch application',
      };
    }
  }

  private resolveHealthStatus(statuses: string[]): string {
    return (
      statuses.find((status) => status !== ArgoHealthStatus.Healthy) ??
      ArgoHealthStatus.Healthy
    );
  }

  private resolveSyncStatus(statuses: string[]): string {
    return (
      statuses.find((status) => status !== ArgoSyncStatus.Synced) ??
      ArgoSyncStatus.Synced
    );
  }
}
