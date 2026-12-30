import { Injectable, Logger } from '@nestjs/common';
import { isAxiosError } from 'axios';
import { projectNamespace } from 'src/_utils/functions/project-keys.function';
import { ArgoCdRequests, ArgoResourceRef } from './argocd.requests';

// The ApplicationSet creates a project's Application a few minutes after the commit at most.
const SYNC_ATTEMPTS = 20;
const SYNC_RETRY_MS = 15_000;
const REFRESH_WAIT_MS = 30_000;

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
 */
@Injectable()
export class ArgoCdSyncService {
  private readonly logger = new Logger(ArgoCdSyncService.name);

  constructor(private readonly argoCdRequests: ArgoCdRequests) {}

  /** Runs in the background: the request that published the project does not wait for Argo. */
  projectPublished(projectId: string, change: ProjectPublished): void {
    void this.apply(projectId, change).catch((error) =>
      this.logger.error(
        `Argo sync of project ${projectId} failed: ${describe(error)}`,
      ),
    );
  }

  async apply(projectId: string, change: ProjectPublished): Promise<void> {
    const app = projectNamespace(projectId);
    await this.syncWhenReady(app);
    if (!change.created && change.secretsChanged) {
      // `deploy-agent-` starts the name of the Deployment's ReplicaSets.
      await this.reloadSecrets(app, app, 'deploy-agent-env', (owner) =>
        owner.startsWith('deploy-agent-'),
      );
    }
  }

  servicePublished(
    projectId: string,
    service: string,
    change: { secretsChanged: boolean },
  ): void {
    void this.applyService(projectId, service, change).catch((error) =>
      this.logger.error(
        `Argo sync of ${service} in project ${projectId} failed: ${describe(error)}`,
      ),
    );
  }

  /** Only the pull Secret: the kubelet reads it at each pull, a running pod needs no restart. */
  registryLoginChanged(projectId: string, service: string): void {
    const namespace = projectNamespace(projectId);
    const app = `${namespace}-${service}`;
    void this.syncWhenReady(app)
      .then(() => this.refreshSecret(app, namespace, `${service}-registry`))
      .catch((error) =>
        this.logger.error(
          `Refresh of the registry login of ${service} in project ${projectId} failed: ${describe(error)}`,
        ),
      );
  }

  async applyService(
    projectId: string,
    service: string,
    { secretsChanged }: { secretsChanged: boolean },
  ): Promise<void> {
    const namespace = projectNamespace(projectId);
    const app = `${namespace}-${service}`;
    await this.syncWhenReady(app);
    if (secretsChanged) {
      await this.reloadSecrets(
        app,
        namespace,
        `${service}-env`,
        (owner) => owner === service,
      );
    }
  }

  private async syncWhenReady(app: string): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.argoCdRequests.sync(app);
      } catch (error) {
        // A sync already running (auto-sync) does the same work.
        if (
          status(error) === 400 &&
          /already in progress/i.test(describe(error))
        )
          return;
        const notCreatedYet = status(error) === 404 || status(error) === 403;
        if (!notCreatedYet || attempt === SYNC_ATTEMPTS) throw error;
        await this.sleep(SYNC_RETRY_MS);
      }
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
    for (let waited = 0; waited < REFRESH_WAIT_MS; waited += 1000) {
      const manifest = await this.argoCdRequests.getResourceManifest(
        app,
        externalSecret,
      );
      const refreshed = Date.parse(manifest.status?.refreshTime ?? '');
      // Second precision on both sides.
      if (refreshed >= Math.floor(asked / 1000) * 1000) break;
      await this.sleep(1000);
    }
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

const status = (error: unknown) =>
  isAxiosError(error) ? error.response?.status : undefined;

const describe = (error: unknown) =>
  isAxiosError(error)
    ? `${error.response?.status ?? ''} ${JSON.stringify(error.response?.data ?? error.message)}`
    : error instanceof Error
      ? error.message
      : String(error);
