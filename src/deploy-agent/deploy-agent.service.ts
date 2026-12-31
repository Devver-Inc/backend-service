import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Response } from 'express';
import { VaultService } from 'src/_shared/vault/vault.service';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import {
  projectNamespace,
  vaultPaths,
} from 'src/_utils/functions/project-keys.function';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { ProjectDocument } from 'src/projects/project.schema';
import { ProjectsService } from 'src/projects/projects.service';
import { ServicesService } from 'src/projects/services.service';
import { CreateAgentDeploymentDto } from './_utils/dto/requests/create-deployment.dto';
import { InitProjectDto } from './_utils/dto/requests/init-project.dto';
import { MergeDeploymentsDto } from './_utils/dto/requests/merge-deployments.dto';
import { GetAgentDeploymentDto } from './_utils/dto/responses/get-deployment.dto';
import { InitProjectResponseDto } from './_utils/dto/responses/init-project-response.dto';
import { deploymentIdentity } from './_utils/functions/deployment-identity.function';
import { escapeRegex } from 'src/_utils/functions/escape-regex.function';
import {
  currentDeployments,
  deployedAt,
} from './_utils/functions/current-deployments.function';
import { branchHost } from './_utils/functions/branch-host.function';
import { failedStage } from './_utils/functions/failed-stage.function';
import { replacedCommits } from './_utils/functions/replaced-commits.function';
import { lastSseEvent } from './_utils/functions/last-sse-event.function';
import {
  DeploymentAction,
  DeploymentStatus,
  PutDeploymentBody,
  ReconcileItem,
  ServiceConfig,
} from './_utils/types/agent.types';
import { NewDeploymentData } from './_utils/types/deployment.types';
import { DeployActivityService } from './deploy-activity.service';
import { DeploymentRunsRepository } from './deployment-runs.repository';
import { DeployAgentMapper } from './deploy-agent.mapper';
import {
  DeployAgentRepository,
  DeploymentLean,
} from './deploy-agent.repository';
import { DeployAgentRequests } from './deploy-agent.requests';
import { EnvReferencesService, hasReferences } from './env-references.service';

const LOGS_TAIL = 200;
// The agent's own time limits add up to less.
const MAX_DEPLOY_MS = 60 * 60_000;

// Mongo stores the DTO's unset fields as null; the agent accepts only strings.
const agentServiceSpec = (config?: ServiceConfig): ServiceConfig =>
  Object.fromEntries(
    Object.entries(config ?? {}).filter(([, value]) => value != null),
  );

@Injectable()
export class DeployAgentService {
  private readonly logger = new Logger(DeployAgentService.name);
  private readonly previewDomain: string;

  constructor(
    private readonly deployAgentRepository: DeployAgentRepository,
    private readonly deployAgentRequests: DeployAgentRequests,
    private readonly deployAgentMapper: DeployAgentMapper,
    @Inject(forwardRef(() => ProjectsService))
    private readonly projectsService: ProjectsService,
    private readonly vault: VaultService,
    private readonly envReferences: EnvReferencesService,
    private readonly services: ServicesService,
    private readonly activity: DeployActivityService,
    private readonly runs: DeploymentRunsRepository,
    configService: ConfigService<EnvironmentVariables, true>,
  ) {
    this.previewDomain = `preview.${configService.get('DEPLOY_AGENT').K8S_BASE_DOMAIN}`;
  }

  getArgoAppName = async (
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<string> => {
    await this.projectsService.assertProjectAccess(projectId, user);
    return projectNamespace(projectId);
  };

  isAgentHealthy = (projectId: string): Promise<boolean> =>
    this.deployAgentRequests.health(projectId);

  /**
   * `devver init`: the repo is named after the code's root commit, so every
   * clone and every init of the same code lands in the same repo.
   */
  initProject = async (
    projectId: string,
    dto: InitProjectDto,
    user: LogtoUserWithOrganizations,
  ): Promise<InitProjectResponseDto> => {
    await this.projectsService.assertCanPush(projectId, user);
    await this.deployAgentRequests.putRepo(projectId, dto.rootCommit);
    return this.deployAgentMapper.toInitResponse(projectId, dto.rootCommit);
  };

  listDeployments = async (
    projectId: string,
    user: LogtoUserWithOrganizations,
    rootCommit?: string,
  ): Promise<GetAgentDeploymentDto[]> => {
    await this.projectsService.assertProjectAccess(projectId, user);
    const docs = await this.deployAgentRepository.findDeployments({
      projectId,
    });
    const serviceNames = [
      ...new Set(
        docs.filter((d) => d.status !== 'failed').map((d) => d.serviceName),
      ),
    ];
    // One pod down shows its own deployments as degraded, not the whole list as an error.
    const processes = await Promise.all(
      serviceNames.map((name) =>
        this.deployAgentRequests
          .listDeployments(projectId, name)
          .catch(() => undefined),
      ),
    );
    const byService = new Map(
      serviceNames.map((name, i) => [name, processes[i]]),
    );
    const byId = new Map(
      processes.flatMap((p) => p ?? []).map((p) => [p.id, p]),
    );
    await this.settlePreparing(docs, byService);
    const aliases = this.branchAliases(
      projectId,
      docs.filter((d) => d.status === 'ready'),
    );
    const runs = await this.runs.succeededOf(
      projectId,
      docs.map((d) => d.deploymentId),
    );
    return docs
      .filter((doc) => !rootCommit || doc.repo === rootCommit)
      .map((doc) =>
        this.deployAgentMapper.toAgentDeploymentDto(
          doc,
          byId.get(doc.deploymentId),
          aliases.get(doc.deploymentId)?.[0],
          replacedCommits(
            runs.filter((run) => run.deploymentId === doc.deploymentId),
            doc.commit,
          ),
        ),
      );
  };

  renameDeployment = async (
    projectId: string,
    deploymentId: string,
    displayName: string,
    user: LogtoUserWithOrganizations,
  ): Promise<{ displayName: string }> => {
    await this.projectsService.assertCanPush(projectId, user);
    await this.deployAgentRepository.renameDeployment(
      projectId,
      deploymentId,
      displayName,
    );
    return { displayName };
  };

  getLogs = async (
    projectId: string,
    deploymentId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<string> => {
    // An app may print its secrets: logs go to who may deploy, not viewers.
    await this.projectsService.assertCanPush(projectId, user);
    const { serviceName, status, errorLogs } = await this.findOrFail(
      projectId,
      deploymentId,
    );
    // The agent keeps nothing of a failed deploy.
    if (status === 'failed') return errorLogs ?? '';
    return this.deployAgentRequests.getLogs(
      projectId,
      serviceName,
      deploymentId,
      LOGS_TAIL,
    );
  };

  control = async (
    projectId: string,
    deploymentId: string,
    action: DeploymentAction,
    user: LogtoUserWithOrganizations,
  ): Promise<void> => {
    await this.projectsService.assertCanPush(projectId, user);
    const deployment = await this.findOrFail(projectId, deploymentId);
    if (deployment.status !== 'ready') {
      throw new BadRequestException('DEPLOYMENT_NOT_READY');
    }
    const starts =
      action === 'start' || (action === 'restart' && deployment.stopped);
    if (starts) {
      await this.replay(projectId, deployment);
    } else {
      await this.deployAgentRequests.control(
        projectId,
        deployment.serviceName,
        deploymentId,
        action,
      );
    }
    if (action !== 'restart' || starts) {
      await this.deployAgentRepository.setStopped(
        projectId,
        deploymentId,
        action === 'stop',
      );
    }
    this.activity.changed(projectId);
  };

  /** Sends a recorded deployment to the agent again, which starts it or moves its branch URL. */
  private replay = async (
    projectId: string,
    deployment: DeploymentLean,
  ): Promise<void> => {
    const ready = await this.deployAgentRepository.findDeployments({
      projectId,
      serviceName: deployment.serviceName,
      status: 'ready',
    });
    const response = await this.deployAgentRequests.putDeployment(
      projectId,
      deployment.serviceName,
      deployment.deploymentId,
      await this.agentBody(
        deployment,
        this.branchAliases(projectId, ready).get(deployment.deploymentId),
      ),
    );
    const last = lastSseEvent(await response.text());
    if (last?.event !== 'done') {
      throw new HttpException(
        last?.event === 'failed'
          ? (last.data as Record<string, unknown>)
          : {
              code: 'AGENT_STREAM_ERROR',
              message: 'Deploy agent stream broke',
            },
        HttpStatus.UNPROCESSABLE_ENTITY,
      );
    }
  };

  /**
   * A deploy whose backend stopped before its end stays `preparing`: the agent
   * lists it once it succeeded, and past the longest deploy it has failed.
   */
  private settlePreparing = async (
    docs: DeploymentLean[],
    byService: Map<string, DeploymentStatus[] | undefined>,
  ): Promise<void> => {
    for (const doc of docs) {
      const known = byService.get(doc.serviceName);
      if (doc.status !== 'preparing' || !known) continue;
      const process = known.find((p) => p.id === doc.deploymentId);
      if (process) {
        doc.status = 'ready';
        doc.deployedAt = new Date(process.startedAt);
      } else if (Date.now() - doc.createdAt.getTime() > MAX_DEPLOY_MS) {
        doc.status = 'failed';
      } else continue;
      await this.deployAgentRepository.markDeployment(
        doc.projectId,
        doc.deploymentId,
        doc.status,
        null,
        doc.deployedAt,
      );
    }
  };

  removeDeployment = async (
    projectId: string,
    deploymentId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<void> => {
    await this.projectsService.assertCanPush(projectId, user);
    const { serviceName } = await this.findOrFail(projectId, deploymentId);
    const ready = await this.deployAgentRepository.findDeployments({
      projectId,
      serviceName,
      status: 'ready',
    });
    await this.deployAgentRequests.deleteDeployment(
      projectId,
      serviceName,
      deploymentId,
    );
    await this.vault.delete(vaultPaths.deployment(projectId, deploymentId));
    await this.deployAgentRepository.deleteDeployment(projectId, deploymentId);
    this.activity.changed(projectId);

    const [branchUrl] =
      this.branchAliases(projectId, ready).get(deploymentId) ?? [];
    if (!branchUrl) return;
    const others = ready.filter((d) => d.deploymentId !== deploymentId);
    const aliases = this.branchAliases(projectId, others);
    const next = others.find((d) =>
      aliases.get(d.deploymentId)?.includes(branchUrl),
    );
    if (!next || next.stopped) return;
    // Not awaited: it is built again if its process is gone.
    void this.replay(projectId, next).catch((error: unknown) =>
      this.logger.error(`moving ${branchUrl} to ${next.deploymentId}`, error),
    );
  };

  private findOrFail = async (
    projectId: string,
    deploymentId: string,
  ): Promise<DeploymentLean> => {
    const deployment = await this.deployAgentRepository.findDeployment(
      projectId,
      deploymentId,
    );
    if (!deployment) throw new NotFoundException('DEPLOYMENT_NOT_FOUND');
    return deployment;
  };

  /**
   * Deployment id → its branch URL, for the latest ready deployment of each
   * branch and service. A worker's is never routed nor shown: it only tells
   * which deployment is its branch's current one.
   */
  branchAliases = (
    projectId: string,
    ready: DeploymentLean[],
  ): Map<string, string[]> => {
    return new Map(
      currentDeployments(ready).map((d) => [
        d.deploymentId,
        [this.branchHostOf(projectId, d.branch!, d.serviceName)],
      ]),
    );
  };

  private branchHostOf = (
    projectId: string,
    branch: string,
    service: string,
  ): string => branchHost(branch, service, projectId, this.previewDomain);

  /** What the agent passes to a deployment's processes: its env plus what the platform adds. */
  private agentEnv = (
    projectId: string,
    env: Record<string, string>,
  ): Record<string, string> => ({
    ...env,
    // Lets an API allow every preview of its project in CORS, whatever their URLs.
    DEVVER_PREVIEW_ORIGIN_REGEX: `^https://[a-z0-9-]+--${projectId}\\.${escapeRegex(this.previewDomain)}$`,
  });

  /**
   * Every deploy is a new deployment of one commit, as on the local server.
   * Its parent is the nearest ready deployment on the commit's first-parent
   * history (the agent walks the git history). A commit already deployed for
   * the service is never deployed twice: unchanged (env and service) it is a
   * 409 with that deployment, otherwise that deployment is redeployed in
   * place. An older deployment of the branch, unchanged, takes the branch URL
   * back instead of the 409 (a rollback; the agent only moves the route).
   * `amend` swaps the would-be parent (of the same service and branch) to the
   * new commit instead, keeping its id, URL and lineage; with no such ancestor
   * it is an ordinary deploy. Streams the agent's SSE; see `launch`.
   */
  deploy = async (
    projectId: string,
    dto: CreateAgentDeploymentDto,
    user: LogtoUserWithOrganizations,
    response: Response,
  ): Promise<void> => {
    const project = await this.projectsService.assertCanPush(projectId, user);
    const { name: serviceName, ...service } = dto.service;
    const ready = await this.deployAgentRepository.findDeployments({
      projectId,
      repo: dto.rootCommit,
      status: 'ready',
    });
    const env = dto.env ?? {};
    const branch = dto.branch ?? null;
    // Another branch on the same commit gets its own deployment, so its branch URL exists.
    const deployed = ready.find(
      (d) =>
        d.serviceName === serviceName &&
        d.commit === dto.commit &&
        (d.branch ?? null) === branch,
    );
    if (deployed) {
      // A secret or a URL behind a reference may have changed: the agent compares the values.
      const unchanged =
        !hasReferences(env) &&
        isDeepStrictEqual(
          agentServiceSpec(deployed.service),
          agentServiceSpec(service),
        ) &&
        isDeepStrictEqual(
          (await this.vault.read(
            vaultPaths.deployment(projectId, deployed.deploymentId),
          )) ?? {},
          env,
        );
      // An older deployment of the branch takes its branch URL back: a rollback.
      const holdsBranchUrl =
        !branch ||
        this.branchAliases(projectId, ready).has(deployed.deploymentId);
      if (unchanged && holdsBranchUrl && !deployed.stopped) {
        throw new ConflictException({
          code: 'ALREADY_DEPLOYED',
          message: 'This commit is already deployed.',
          deploymentId: deployed.deploymentId,
          url: service.worker ? null : `https://${deployed.host}`,
        });
      }
    }
    const nearest = (candidates: typeof ready) =>
      this.deployAgentRequests
        .parentOf(projectId, dto.rootCommit, {
          commit: dto.commit,
          candidates: candidates.map((d) => ({
            deploymentId: d.deploymentId,
            commit: d.commit,
          })),
        })
        .then(({ parentDeploymentId }) =>
          ready.find((d) => d.deploymentId === parentDeploymentId),
        );
    const amended =
      deployed ??
      (dto.amend
        ? await nearest(
            ready.filter(
              (d) =>
                d.serviceName === serviceName && (d.branch ?? null) === branch,
            ),
          )
        : undefined);
    const parent = amended ? undefined : await nearest(ready);
    await this.launch(
      projectId,
      project,
      {
        repo: dto.rootCommit,
        commit: dto.commit,
        parentDeploymentId: amended
          ? amended.parentDeploymentId
          : (parent?.deploymentId ?? null),
        secondParentDeploymentId: amended?.secondParentDeploymentId ?? null,
        serviceName,
        service,
        branch,
      },
      env,
      response,
      amended,
    );
  };

  /**
   * Combines two ready deployments of one repo into a new deployment whose
   * commit is a git merge of theirs; both stay as they are. It runs with the
   * first one's service and env. Same commit, conflicts or unrelated
   * histories create nothing.
   */
  merge = async (
    projectId: string,
    { firstDeploymentId, secondDeploymentId }: MergeDeploymentsDto,
    user: LogtoUserWithOrganizations,
    response: Response,
  ): Promise<void> => {
    const project = await this.projectsService.assertCanPush(projectId, user);
    if (firstDeploymentId === secondDeploymentId) {
      throw new BadRequestException('SAME_DEPLOYMENT');
    }
    const [first, second] = await Promise.all([
      this.deployAgentRepository.findDeployment(projectId, firstDeploymentId),
      this.deployAgentRepository.findDeployment(projectId, secondDeploymentId),
    ]);
    if (!first || !second) throw new NotFoundException('DEPLOYMENT_NOT_FOUND');
    if (first.repo !== second.repo) {
      throw new BadRequestException('DIFFERENT_REPOSITORIES');
    }
    if (first.status !== 'ready' || second.status !== 'ready') {
      throw new BadRequestException('DEPLOYMENT_NOT_READY');
    }
    if (first.commit === second.commit) {
      throw new BadRequestException('SAME_REVISION');
    }
    const { commit } = await this.deployAgentRequests.mergeCommits(
      projectId,
      first.repo,
      first.commit,
      second.commit,
    );
    const env =
      (await this.vault.read(
        vaultPaths.deployment(projectId, first.deploymentId),
      )) ?? {};
    await this.launch(
      projectId,
      project,
      {
        repo: first.repo,
        commit,
        parentDeploymentId: first.deploymentId,
        secondParentDeploymentId: second.deploymentId,
        serviceName: first.serviceName,
        service: first.service,
      },
      env,
      response,
    );
  };

  /**
   * Creates the service on its first deploy, and answers SERVICE_NOT_READY
   * until its pod runs: the caller sends the same deploy again.
   * Starts the agent deploy, records the deployment as preparing, and streams
   * a `deployment` event (id, parents, url, amended) then the agent's own
   * phases and `done` or `failed`. Errors before the agent's 200 surface as
   * JSON 4xx/5xx and record nothing. The upstream is read to the end even if
   * the client leaves, so the outcome is always recorded; only `ready` ones
   * are replayed. An amend reuses the deployment's id: the agent swaps it
   * blue/green and keeps the old commit running if the new one fails.
   */
  private launch = async (
    projectId: string,
    project: ProjectDocument,
    deployment: Omit<
      NewDeploymentData,
      'projectId' | 'organizationId' | 'deploymentId' | 'host'
    >,
    env: Record<string, string>,
    response: Response,
    amended?: DeploymentLean,
  ): Promise<void> => {
    const { id, host } = amended
      ? { id: amended.deploymentId, host: amended.host }
      : deploymentIdentity(
          projectId,
          deployment.serviceName,
          this.previewDomain,
        );
    // The agent takes the branch URL from the branch's previous deployment once this one serves.
    const { worker } = deployment.service;
    const branchUrlHost = deployment.branch
      ? this.branchHostOf(projectId, deployment.branch, deployment.serviceName)
      : null;
    const resolvedEnv = await this.envReferences.resolve(projectId, env, {
      name: deployment.serviceName,
      host: worker ? null : (branchUrlHost ?? host),
      branch: deployment.branch ?? null,
    });
    await this.services.ensureCode(project, deployment.serviceName);
    // Before the deploy: if this process stops meanwhile, the record can still become ready.
    if (!amended) {
      await this.vault.write(vaultPaths.deployment(projectId, id), env);
    }
    const upstream = await this.deployAgentRequests
      .putDeployment(projectId, deployment.serviceName, id, {
        repo: deployment.repo,
        ref: deployment.commit,
        host,
        aliases: branchUrlHost ? [branchUrlHost] : [],
        service: agentServiceSpec(deployment.service),
        env: this.agentEnv(projectId, resolvedEnv),
      })
      .catch(async (error: unknown) => {
        if (!amended) await this.dropEnv(projectId, id);
        if (!(error instanceof ServiceUnavailableException)) throw error;
        throw new ServiceUnavailableException({
          code: 'SERVICE_NOT_READY',
          message: `The pod of '${deployment.serviceName}' is starting. Send the same deploy again in a few seconds.`,
          service: deployment.serviceName,
        });
      });
    if (!amended) {
      await this.deployAgentRepository.createDeployment({
        ...deployment,
        projectId,
        organizationId: project.organizationId,
        deploymentId: id,
        host,
      });
    }

    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream');
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    const send = (chunk: string | Uint8Array) => {
      if (!response.destroyed && !response.writableEnded) response.write(chunk);
    };
    send(
      `event: deployment\ndata: ${JSON.stringify({
        deploymentId: id,
        parentDeploymentId: deployment.parentDeploymentId,
        secondParentDeploymentId: deployment.secondParentDeploymentId,
        url: worker ? null : `https://${host}`,
        branchUrl: branchUrlHost && !worker ? `https://${branchUrlHost}` : null,
        amended: !!amended,
      })}\n\n`,
    );

    const running = this.activity.start({
      projectId,
      deploymentId: id,
      serviceName: deployment.serviceName,
      commit: deployment.commit,
      branch: deployment.branch ?? null,
      amended: !!amended,
    });
    let tail = '';
    try {
      const decoder = new TextDecoder();
      for await (const chunk of upstream.body as unknown as AsyncIterable<Uint8Array>) {
        send(chunk);
        tail = (tail + decoder.decode(chunk, { stream: true })).slice(-65_536);
        this.activity.progress(running, tail);
      }
    } catch (err) {
      send(
        `event: failed\ndata: ${JSON.stringify({ code: 'AGENT_STREAM_ERROR', message: err instanceof Error ? err.message : 'Deploy agent stream broke' })}\n\n`,
      );
    }

    try {
      const last = lastSseEvent(tail);
      if (last?.event === 'done') {
        if (amended) {
          await this.vault.write(vaultPaths.deployment(projectId, id), env);
          await this.deployAgentRepository.amendDeployment(projectId, id, {
            commit: deployment.commit,
            serviceName: deployment.serviceName,
            service: deployment.service,
            branch: deployment.branch,
          });
        } else {
          await this.deployAgentRepository.markDeployment(
            projectId,
            id,
            'ready',
          );
        }
      } else if (!amended) {
        const failure =
          last?.event === 'failed'
            ? (last.data as { message?: string; logs?: string })
            : undefined;
        await this.deployAgentRepository.markDeployment(
          projectId,
          id,
          'failed',
          failedStage(tail),
          undefined,
          {
            error: failure?.message ?? 'The connection to the machine broke.',
            errorLogs: failure?.logs ?? null,
          },
        );
        await this.dropEnv(projectId, id);
      }
    } finally {
      await this.activity.end(running, tail);
    }
    if (!response.writableEnded) response.end();
  };

  private dropEnv = (projectId: string, deploymentId: string): Promise<void> =>
    this.vault
      .delete(vaultPaths.deployment(projectId, deploymentId))
      .catch((error: unknown) =>
        this.logger.error(`env of ${deploymentId} left in Vault`, error),
      );

  /**
   * Desired state a service's agent replays at boot, pinned to its commits: the
   * latest first, as they come back one by one.
   */
  listDesiredDeployments = async (
    projectId: string,
    serviceName: string,
  ): Promise<ReconcileItem[]> => {
    const docs = await this.deployAgentRepository.findDeployments({
      projectId,
      serviceName,
    });
    const aliases = this.branchAliases(
      projectId,
      docs.filter((d) => d.status === 'ready'),
    );
    return Promise.all(
      docs
        .filter((d) => d.status !== 'failed')
        .sort((a, b) => deployedAt(b) - deployedAt(a))
        .map(async (doc) => ({
          id: doc.deploymentId,
          ...(await this.agentBody(doc, aliases.get(doc.deploymentId))),
          stopped: !!doc.stopped,
          preparing: doc.status === 'preparing',
        })),
    );
  };

  private agentBody = async (
    doc: DeploymentLean,
    aliases: string[] = [],
  ): Promise<PutDeploymentBody> => ({
    repo: doc.repo,
    ref: doc.commit,
    host: doc.host,
    aliases,
    service: agentServiceSpec(doc.service),
    env: this.agentEnv(
      doc.projectId,
      await this.envReferences.resolveKnown(
        doc.projectId,
        (await this.vault.read(
          vaultPaths.deployment(doc.projectId, doc.deploymentId),
        )) ?? {},
        {
          name: doc.serviceName,
          host: doc.service?.worker
            ? null
            : doc.branch
              ? this.branchHostOf(doc.projectId, doc.branch, doc.serviceName)
              : doc.host,
          branch: doc.branch,
        },
      ),
    ),
  });

  deleteProjectState = async (projectId: string): Promise<void> => {
    const deployments = await this.deployAgentRepository.findDeployments({
      projectId,
    });
    await Promise.all(
      deployments.map((d) =>
        this.vault.delete(vaultPaths.deployment(projectId, d.deploymentId)),
      ),
    );
    await this.deployAgentRepository.deleteDeployments({ projectId });
    await this.runs.deleteByProject(projectId);
  };
}
