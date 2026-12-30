import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnApplicationShutdown,
} from '@nestjs/common';
import { isAxiosError } from 'axios';
import { projectNamespace } from 'src/_utils/functions/project-keys.function';
import { ArgoSyncJob } from './argocd-sync-job.schema';
import { ArgoCdSyncJobsRepository } from './argocd-sync-jobs.repository';
import { ArgoCdRequests, ArgoResourceRef } from './argocd.requests';

const CHECK_MS = 5_000;
const MAX_RUNNING = 10;
// The ApplicationSet creates a project's Application a few minutes after the commit at most.
const FAST_ATTEMPTS = 20;
const FAST_RETRY_MS = 15_000;
const SLOW_RETRY_MS = 5 * 60_000;
// About a day.
const MAX_ATTEMPTS = 300;
const REFRESH_WAIT_MS = 30_000;
// Longer than the Vault write and the push that follow.
const EXPECTED_MS = 2 * 60_000;

export interface ProjectPublished {
  created: boolean;
  secretsChanged: boolean;
}

/**
 * Argo rereads git about every 30 s and ESO rereads Vault every 15 min, so
 * after the backend writes Vault and commits values it forces both, through
 * the Argo API only (no Kubernetes rights): sync the Application, and when
 * the secrets of a running pod changed, refresh its ExternalSecret then
 * recreate the pod, which reads its env only at start.
 *
 * Each is a job in MongoDB, retried until it succeeds: a pod left on its old
 * env shows nowhere, and sending the same env again changes nothing.
 */
@Injectable()
export class ArgoCdSyncService
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private readonly logger = new Logger(ArgoCdSyncService.name);
  private timer?: NodeJS.Timeout;
  private claiming = false;
  private running = 0;

  constructor(
    private readonly argoCdRequests: ArgoCdRequests,
    private readonly jobs: ArgoCdSyncJobsRepository,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.runDue(), CHECK_MS);
  }

  onApplicationShutdown(): void {
    clearInterval(this.timer);
  }

  projectPublished = (
    projectId: string,
    { created, secretsChanged }: ProjectPublished,
  ): Promise<void> =>
    this.request({
      projectId,
      service: null,
      reload: !created && secretsChanged,
    });

  servicePublished = (
    projectId: string,
    service: string,
    { secretsChanged }: { secretsChanged: boolean },
  ): Promise<void> =>
    this.request({ projectId, service, reload: secretsChanged });

  /** Called before the new env is written: if this process stops right after, the pod still gets it. */
  envWillChange = (projectId: string, service: string): Promise<void> =>
    this.jobs.request(
      appOf(projectId, service),
      { projectId, service, reload: true },
      new Date(Date.now() + EXPECTED_MS),
    );

  /** Only the pull Secret: the kubelet reads it at each pull, a running pod needs no restart. */
  registryLoginChanged = (projectId: string, service: string): Promise<void> =>
    this.request({ projectId, service, registry: true });

  serviceDeleted = (projectId: string, service: string): Promise<void> =>
    this.jobs.delete({ _id: appOf(projectId, service) });

  projectDeleted = (projectId: string): Promise<void> =>
    this.jobs.delete({ projectId });

  private request = async (
    request: Parameters<ArgoCdSyncJobsRepository['request']>[1],
  ): Promise<void> => {
    await this.jobs.request(
      appOf(request.projectId, request.service),
      request,
      new Date(),
    );
    void this.runDue();
  };

  /** Starts every due job, without waiting for their end. */
  runDue = async (): Promise<void> => {
    if (this.claiming) return;
    this.claiming = true;
    try {
      while (this.running < MAX_RUNNING) {
        const job = await this.jobs.claim();
        if (!job) return;
        this.running++;
        void this.run(job).finally(() => this.running--);
      }
    } catch (error) {
      this.logger.warn(`Argo sync jobs not read: ${describe(error)}`);
    } finally {
      this.claiming = false;
    }
  };

  private run = async (job: ArgoSyncJob): Promise<void> => {
    try {
      try {
        await this.apply(job);
      } catch (error) {
        await this.retryLater(job, error);
        return;
      }
      await this.jobs.finish(job);
    } catch (error) {
      // Its lock expires, then it runs again.
      this.logger.error(`Argo sync job ${job._id}: ${describe(error)}`);
    }
  };

  private retryLater = async (
    job: ArgoSyncJob,
    error: unknown,
  ): Promise<void> => {
    if (job.attempts >= MAX_ATTEMPTS) {
      this.logger.error(`Argo sync of ${job._id} failed: ${describe(error)}`);
      return this.jobs.postpone(job, { failed: true });
    }
    if (!notCreatedYet(error) || job.attempts >= FAST_ATTEMPTS) {
      this.logger.warn(
        `Argo sync of ${job._id}, attempt ${job.attempts}: ${describe(error)}`,
      );
    }
    const delay = job.attempts < FAST_ATTEMPTS ? FAST_RETRY_MS : SLOW_RETRY_MS;
    return this.jobs.postpone(job, { runAt: new Date(Date.now() + delay) });
  };

  private apply = async ({
    _id: app,
    projectId,
    service,
    reload,
    registry,
  }: ArgoSyncJob): Promise<void> => {
    const namespace = projectNamespace(projectId);
    await this.sync(app);
    if (registry) {
      await this.refreshSecret(app, namespace, `${service}-registry`);
    }
    if (!reload) return;
    if (service) {
      await this.reloadSecrets(
        app,
        namespace,
        `${service}-env`,
        (owner) => owner === service,
      );
    } else {
      // `deploy-agent-` starts the name of the Deployment's ReplicaSets.
      await this.reloadSecrets(app, namespace, 'deploy-agent-env', (owner) =>
        owner.startsWith('deploy-agent-'),
      );
    }
  };

  private async sync(app: string): Promise<void> {
    try {
      await this.argoCdRequests.sync(app);
    } catch (error) {
      // A sync already running (auto-sync) does the same work.
      const running =
        status(error) === 400 && /already in progress/i.test(describe(error));
      if (!running) throw error;
    }
  }

  private async refreshSecret(
    app: string,
    namespace: string,
    secret: string,
  ): Promise<void> {
    const externalSecret: ArgoResourceRef = {
      namespace,
      resourceName: secret,
      group: 'external-secrets.io',
      version: 'v1',
      kind: 'ExternalSecret',
    };
    const asked = Date.now();
    await this.argoCdRequests.runResourceAction(app, externalSecret, 'refresh');
    while (Date.now() - asked < REFRESH_WAIT_MS) {
      const manifest = await this.argoCdRequests.getResourceManifest(
        app,
        externalSecret,
      );
      const refreshed = Date.parse(manifest.status?.refreshTime ?? '');
      // Second precision on both sides.
      if (refreshed >= Math.floor(asked / 1000) * 1000) return;
      await this.sleep(1000);
    }
    throw new Error(`${secret} is not refreshed yet`);
  }

  private async reloadSecrets(
    app: string,
    namespace: string,
    secret: string,
    owns: (owner: string) => boolean,
  ): Promise<void> {
    await this.refreshSecret(app, namespace, secret);
    // Not the Deployment restart action: the ApplicationSet's selfHeal reverts
    // its restartedAt annotation at once. A deleted pod is recreated by its
    // owner and reads the new Secret, without drifting from git.
    const pods = (await this.argoCdRequests.getResourceTree(app)).filter(
      (node) =>
        node.kind === 'Pod' && node.parentRefs?.some((ref) => owns(ref.name)),
    );
    for (const pod of pods) {
      await this.argoCdRequests.deleteResource(app, {
        namespace,
        resourceName: pod.name,
        group: '',
        version: 'v1',
        kind: 'Pod',
      });
    }
  }

  private sleep = (ms: number) =>
    new Promise((resolve) => setTimeout(resolve, ms));
}

const appOf = (projectId: string, service: string | null): string =>
  [projectNamespace(projectId), service].filter(Boolean).join('-');

const status = (error: unknown) =>
  isAxiosError(error) ? error.response?.status : undefined;

const notCreatedYet = (error: unknown) =>
  status(error) === 404 || status(error) === 403;

const describe = (error: unknown) =>
  isAxiosError(error)
    ? `${error.response?.status ?? ''} ${JSON.stringify(error.response?.data ?? error.message)}`
    : error instanceof Error
      ? error.message
      : String(error);
