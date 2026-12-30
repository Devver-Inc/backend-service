import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GitHubService } from 'src/_shared/github/github.service';
import { VaultService } from 'src/_shared/vault/vault.service';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import {
  projectNamespace,
  vaultPaths,
} from 'src/_utils/functions/project-keys.function';
import { ArgoCdSyncService } from 'src/argocd/argocd-sync.service';
import { ArgoCdRequests } from 'src/argocd/argocd.requests';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { parseImage } from './_utils/functions/image-reference.function';
import { ENV_NAME_PATTERN } from './_utils/constants/service-patterns';
import { PutServiceDto } from './_utils/dto/requests/put-service.dto';
import {
  GetServiceDto,
  ProjectServicesDto,
} from './_utils/dto/responses/get-service.dto';
import { ServiceLean, ServicesRepository } from './services.repository';
import {
  agentValuesYaml,
  imageValuesYaml,
  manifestName,
  portHost,
} from './infrastructure/service-values-yaml';
import { ProjectDomain } from './project.domain';
import { ProjectDocument } from './project.schema';
import {
  ServiceSpec,
  ManifestStatus,
  ServicePort,
  Size,
} from './project.types';
import { DeployAgentRepository } from 'src/deploy-agent/deploy-agent.repository';
import { fitsQuota, PROJECT_QUOTAS, projectUsage } from './sizes';

const LOGS_TAIL = 200;

@Injectable()
export class ServicesService {
  private readonly logger = new Logger(ServicesService.name);
  private readonly previewDomain: string;
  private readonly backendUrl: string;

  constructor(
    private readonly repository: ServicesRepository,
    private readonly githubService: GitHubService,
    private readonly vault: VaultService,
    private readonly argoCdSync: ArgoCdSyncService,
    private readonly envReferences: EnvReferencesService,
    private readonly deployments: DeployAgentRepository,
    private readonly argoCdRequests: ArgoCdRequests,
    configService: ConfigService<EnvironmentVariables, true>,
  ) {
    const { K8S_BASE_DOMAIN, BACKEND_INTERNAL_URL } =
      configService.get('DEPLOY_AGENT');
    this.previewDomain = `preview.${K8S_BASE_DOMAIN}`;
    this.backendUrl = BACKEND_INTERNAL_URL;
  }

  list = async (project: ProjectDocument): Promise<ProjectServicesDto> => {
    const services = await this.repository.findByProject(
      project._id.toString(),
    );
    return {
      quota: PROJECT_QUOTAS[project.size],
      usage: projectUsage(services),
      services: services.map(this.toDto),
    };
  };

  /** Each service with its manifest folder, also the end of its Argo app name. */
  manifests = (
    projectId: string,
  ): Promise<{ name: string; manifest: string }[]> =>
    this.repository.findByProject(projectId).then((services) =>
      services.map((service) => ({
        name: service.name,
        manifest: manifestName(service),
      })),
    );

  /** Creates the service or replaces its definition; without `env`, it keeps the one it has. */
  put = async (
    project: ProjectDocument,
    name: string,
    dto: PutServiceDto,
    user: LogtoUserWithOrganizations,
  ): Promise<GetServiceDto> => {
    this.assertCanDeploy(project, user);
    const projectId = project._id.toString();
    const services = await this.repository.findByProject(projectId);
    const current = services.find((service) => service.name === name);
    const others = services.filter((service) => service !== current);
    if (current && !current.image !== !dto.image) {
      throw new ConflictException({
        code: 'SERVICE_KIND_IMMUTABLE',
        message:
          'A service cannot change between an image and code. Delete it first; its data is lost.',
      });
    }
    if (!dto.image) {
      const imageOnly = { ...dto, image: undefined, size: undefined };
      if (Object.values(imageOnly).some((value) => value !== undefined)) {
        throw new BadRequestException({
          code: 'IMAGE_REQUIRED',
          message:
            'Without an image, the service runs the project code: only size is allowed.',
        });
      }
      return this.toDto(
        await this.save(project, codeSpec(name, dto.size), others, current),
      );
    }

    const spec: ServiceSpec = {
      name,
      image: dto.image,
      size: dto.size ?? Size.S,
      ports: (dto.ports ?? []).map(({ name, port, public: isPublic }) => ({
        name,
        port,
        public: !!isPublic,
      })),
      volume: dto.volume
        ? { path: dto.volume.path, size: dto.volume.size }
        : null,
      links: dto.links ?? [],
      command: dto.command ?? [],
      args: dto.args ?? [],
      envNames: dto.env
        ? Object.keys(dto.env).sort()
        : (current?.envNames ?? []),
    };
    this.assertLinksExist(spec, others);
    this.assertHostsAreFree(projectId, spec, others);
    if (current && !isDeepStrictEqual(current.volume ?? null, spec.volume)) {
      throw new ConflictException({
        code: 'VOLUME_IMMUTABLE',
        message:
          'A volume cannot change after creation. Delete the service and create it again; its data is lost.',
      });
    }
    return this.toDto(await this.save(project, spec, others, current, dto.env));
  };

  /** The pod a deploy needs: created on the service's first one, its manifest pushed again if that failed. */
  ensureCode = async (
    project: ProjectDocument,
    name: string,
  ): Promise<void> => {
    const services = await this.repository.findByProject(
      project._id.toString(),
    );
    const current = services.find((service) => service.name === name);
    if (current?.image) {
      throw new ConflictException({
        code: 'SERVICE_IS_IMAGE',
        message: `'${name}' runs a Docker image: deploy the code under another name.`,
      });
    }
    if (current?.manifestStatus === ManifestStatus.PUSHED) return;
    await this.save(
      project,
      codeSpec(name, current?.size),
      services.filter((service) => service !== current),
      current,
    );
  };

  /** The project's agent token changed: its code pods read it only at start. */
  reloadCode = async (project: ProjectDocument): Promise<void> => {
    const projectId = project._id.toString();
    for (const service of await this.repository.findByProject(projectId)) {
      if (service.image) continue;
      await this.argoCdSync.servicePublished(projectId, manifestName(service), {
        secretsChanged: true,
      });
    }
  };

  /** A setting of the project changed the manifest of its code services. */
  republishCode = async (project: ProjectDocument): Promise<void> => {
    const services = await this.repository.findByProject(
      project._id.toString(),
    );
    for (const service of services) {
      if (service.image) continue;
      await this.save(
        project,
        codeSpec(service.name, service.size),
        services.filter((other) => other !== service),
        service,
      );
    }
  };

  usingRegistry = async (
    projectId: string,
    host: string,
  ): Promise<ServiceLean[]> =>
    (await this.repository.findByProject(projectId)).filter(
      ({ image }) => image && parseImage(image).host === host,
    );

  /** The services of this registry pull with the new login; their running pods do not need it. */
  registryLoginChanged = async (
    project: ProjectDocument,
    host: string,
  ): Promise<void> => {
    const projectId = project._id.toString();
    const services = await this.repository.findByProject(projectId);
    for (const service of await this.usingRegistry(projectId, host)) {
      await this.save(
        project,
        specOf(service),
        services.filter(({ name }) => name !== service.name),
        service,
      );
      await this.argoCdSync.registryLoginChanged(
        projectId,
        manifestName(service),
      );
    }
  };

  private async save(
    project: ProjectDocument,
    spec: ServiceSpec,
    others: ServiceLean[],
    current?: ServiceLean,
    rawEnv?: Record<string, string>,
  ): Promise<ServiceLean> {
    const projectId = project._id.toString();
    this.assertFits(project.size, [...others, spec]);
    // Resolved here: the pod reads its env straight from Vault.
    const env =
      rawEnv &&
      (await this.envReferences.resolve(projectId, rawEnv, {
        name: spec.name,
        host: this.publicHosts(projectId, spec)[0] ?? null,
        branch: null,
      }));
    if (env) assertValidEnv(env);

    // Otherwise the manifest changes too, which alone recreates the pod.
    const hadAndHasEnv = !!current?.envNames.length && !!spec.envNames.length;
    const secretsChanged = await this.writeEnv(
      projectId,
      spec,
      env,
      hadAndHasEnv,
    );
    // Recorded before the push: a service in git is always known here, so it can be deleted.
    await this.repository.put(projectId, spec, ManifestStatus.PENDING);
    const status = await this.publish(project, spec);
    const saved = await this.repository.put(projectId, spec, status);
    if (status === ManifestStatus.PUSHED) {
      await this.argoCdSync.servicePublished(projectId, manifestName(spec), {
        // A failed push left the pod on the env before that call.
        secretsChanged:
          hadAndHasEnv &&
          (secretsChanged || current.manifestStatus !== ManifestStatus.PUSHED),
      });
    }
    return saved;
  }

  /** Its volume goes with it: the StorageClass and the chart delete the data. */
  remove = async (project: ProjectDocument, name: string): Promise<void> => {
    const projectId = project._id.toString();
    const services = await this.repository.findByProject(projectId);
    const target = services.find((service) => service.name === name);
    if (!target) throw new NotFoundException('SERVICE_NOT_FOUND');
    const linkedBy = services
      .filter(
        (service) => service.name !== name && service.links.includes(name),
      )
      .map((service) => service.name);
    if (linkedBy.length) {
      throw new ConflictException({
        code: 'SERVICE_IN_USE',
        message: 'Other services still link this one.',
        services: linkedBy,
      });
    }
    await this.delete(projectId, target);
  };

  removeAll = async (projectId: string): Promise<void> => {
    for (const service of await this.repository.findByProject(projectId)) {
      await this.delete(projectId, service);
    }
  };

  assertProjectFits = async (projectId: string, size: Size): Promise<void> =>
    this.assertFits(size, await this.repository.findByProject(projectId));

  /** The port a tunnel opens: the named one, else the service's first. */
  tunnelPort = async (
    project: ProjectDocument,
    name: string,
    portName: string | null,
    user: LogtoUserWithOrganizations,
  ): Promise<number> => {
    this.assertCanDeploy(project, user);
    const service = (
      await this.repository.findByProject(project._id.toString())
    ).find((candidate) => candidate.name === name);
    if (!service) throw new NotFoundException('SERVICE_NOT_FOUND');
    const port = portName
      ? service.ports.find((candidate) => candidate.name === portName)
      : service.ports[0];
    if (!port) throw new NotFoundException('PORT_NOT_FOUND');
    return port.port;
  };

  /** An image service's output; a code service has one log per deployment. */
  logs = async (
    project: ProjectDocument,
    name: string,
    user: LogtoUserWithOrganizations,
  ): Promise<string> => {
    // An app may print its secrets: logs go to who may deploy, not viewers.
    this.assertCanDeploy(project, user);
    const projectId = project._id.toString();
    const service = (await this.repository.findByProject(projectId)).find(
      (candidate) => candidate.name === name,
    );
    if (!service) throw new NotFoundException('SERVICE_NOT_FOUND');
    if (!service.image) {
      throw new BadRequestException({
        code: 'SERVICE_IS_CODE',
        message: 'Read the logs of one of its deployments instead.',
      });
    }
    const namespace = projectNamespace(projectId);
    try {
      return await this.argoCdRequests.getPodLogs(
        `${namespace}-${name}`,
        { namespace, podName: `${name}-0`, container: 'service' },
        LOGS_TAIL,
      );
    } catch (error) {
      this.logger.warn(
        `Logs of ${name} in project ${projectId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw new ServiceUnavailableException({
        code: 'LOGS_UNAVAILABLE',
        message: 'The logs cannot be read yet: the service may still start.',
      });
    }
  };

  private assertCanDeploy(
    project: ProjectDocument,
    user: LogtoUserWithOrganizations,
  ): void {
    const roles = user.selectedOrganizationRoles.map((role) => role.roleName);
    if (!ProjectDomain.from(project).canPush(user.id, roles)) {
      throw new ForbiddenException('PUSH_NOT_ALLOWED');
    }
  }

  private assertLinksExist(spec: ServiceSpec, others: ServiceLean[]): void {
    // Code is reached through its URL, `${web.url}`: its ports change at each deploy.
    const known = new Set(
      others.filter(({ image }) => image).map(({ name }) => name),
    );
    const missing = spec.links.filter((link) => !known.has(link));
    if (missing.length) {
      throw new BadRequestException({
        code: 'LINK_NOT_FOUND',
        message: 'Only existing image services can be linked.',
        services: missing,
      });
    }
  }

  // `auth` with a port `admin` and a service `auth-admin` would share a URL.
  private assertHostsAreFree(
    projectId: string,
    spec: ServiceSpec,
    others: ServiceLean[],
  ): void {
    const taken = new Set(
      others.flatMap((service) => this.publicHosts(projectId, service)),
    );
    if (this.publicHosts(projectId, spec).some((host) => taken.has(host))) {
      throw new ConflictException({
        code: 'PUBLIC_URL_TAKEN',
        message: 'Another service of the project already has this public URL.',
      });
    }
  }

  // shortcut: two simultaneous calls may both pass, the namespace's ResourceQuota is the hard limit.
  private assertFits(
    size: Size,
    services: Pick<ServiceSpec, 'size' | 'volume'>[],
  ): void {
    const usage = projectUsage(services);
    const quota = PROJECT_QUOTAS[size];
    if (!fitsQuota(usage, quota)) {
      throw new ConflictException({
        code: 'QUOTA_EXCEEDED',
        message: `These services do not fit in a project of size ${size.toUpperCase()}.`,
        usage,
        quota,
      });
    }
  }

  /** Returns whether the stored env changed. */
  private async writeEnv(
    projectId: string,
    spec: ServiceSpec,
    env: Record<string, string> | undefined,
    reload: boolean,
  ): Promise<boolean> {
    if (!env) return false;
    const path = vaultPaths.service(projectId, spec.name);
    const previous = (await this.vault.read(path)) ?? {};
    if (isDeepStrictEqual(previous, env)) return false;
    if (reload) {
      await this.argoCdSync.envWillChange(projectId, manifestName(spec));
    }
    if (Object.keys(env).length) await this.vault.write(path, env);
    else await this.vault.delete(path);
    return true;
  }

  /** A failure is recorded as the manifest status, not thrown: the same PUT retries it. */
  private async publish(
    project: ProjectDocument,
    spec: ServiceSpec,
  ): Promise<ManifestStatus> {
    const projectId = project._id.toString();
    const manifest = manifestName(spec);
    try {
      await this.githubService.pushServiceValuesYaml(
        projectId,
        manifest,
        spec.image
          ? imageValuesYaml(
              projectId,
              { ...spec, image: spec.image },
              this.previewDomain,
              project.registries.some(
                ({ host }) => host === parseImage(spec.image!).host,
              ),
            )
          : agentValuesYaml(
              {
                id: projectId,
                organizationId: project.organizationId,
                overlayEnabled: project.overlayEnabled,
              },
              spec,
              {
                previewDomain: this.previewDomain,
                backendUrl: this.backendUrl,
              },
            ),
      );
      return ManifestStatus.PUSHED;
    } catch (error) {
      this.logger.error(
        `Failed to push services/${manifest}/values.yaml for project ${projectId}:`,
        error,
      );
      return ManifestStatus.FAILED;
    }
  }

  // Manifest first: a failure aborts while the record still allows a retry.
  private async delete(projectId: string, service: ServiceLean): Promise<void> {
    const { name } = service;
    await this.githubService.deleteServiceValuesYaml(
      projectId,
      manifestName(service),
    );
    if (service.image) {
      await this.vault.delete(vaultPaths.service(projectId, name));
    } else {
      const filter = { projectId, serviceName: name };
      for (const d of await this.deployments.findDeployments(filter)) {
        await this.vault.delete(
          vaultPaths.deployment(projectId, d.deploymentId),
        );
      }
      await this.deployments.deleteDeployments(filter);
    }
    await this.argoCdSync.serviceDeleted(projectId, manifestName(service));
    await this.repository.delete(projectId, name);
  }

  private hostOf = (
    projectId: string,
    service: Pick<ServiceSpec, 'name' | 'ports'>,
    port: ServicePort,
  ): string =>
    portHost(projectId, service.name, service.ports, port, this.previewDomain);

  private publicHosts = (
    projectId: string,
    service: Pick<ServiceSpec, 'name' | 'ports'>,
  ): string[] =>
    service.ports
      .filter((port) => port.public)
      .map((port) => this.hostOf(projectId, service, port));

  private toDto = (service: ServiceLean): GetServiceDto => ({
    name: service.name,
    image: service.image,
    size: service.size,
    ports: service.ports.map((port) => ({
      ...port,
      url: port.public
        ? `https://${this.hostOf(service.projectId, service, port)}`
        : null,
    })),
    volume: service.volume ?? null,
    links: service.links,
    command: service.command,
    args: service.args,
    envNames: service.envNames,
    manifestStatus: service.manifestStatus,
    createdAt: service.createdAt,
    updatedAt: service.updatedAt,
  });
}

const specOf = (service: ServiceLean): ServiceSpec => ({
  name: service.name,
  image: service.image,
  size: service.size,
  ports: service.ports,
  volume: service.volume ?? null,
  links: service.links,
  command: service.command,
  args: service.args,
  envNames: service.envNames,
});

// `m` by default: the pod installs, builds and runs every deployment of the service.
const codeSpec = (name: string, size: Size = Size.M): ServiceSpec => ({
  name,
  image: null,
  size,
  ports: [],
  // Its /app is temporary: a new pod builds its deployments again from the git pod.
  volume: null,
  links: [],
  command: [],
  args: [],
  envNames: [],
});

// The chart's ExternalSecret refuses an empty or CHANGEME value: the pod would never start.
function assertValidEnv(env: Record<string, string>): void {
  const invalid = Object.entries(env)
    .filter(
      ([name, value]) =>
        !ENV_NAME_PATTERN.test(name) ||
        !value.trim() ||
        value.trim().toUpperCase() === 'CHANGEME',
    )
    .map(([name]) => name);
  if (invalid.length) {
    throw new BadRequestException({
      code: 'INVALID_ENV',
      message: 'An env name is invalid, or its value is empty or CHANGEME.',
      names: invalid,
    });
  }
}
