import { isDeepStrictEqual } from 'node:util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { GitHubService } from 'src/_shared/github/github.service';
import { VaultService } from 'src/_shared/vault/vault.service';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import { vaultPaths } from 'src/_utils/functions/project-keys.function';
import { ArgoCdSyncService } from 'src/argocd/argocd-sync.service';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { ENV_NAME_PATTERN } from './_utils/constants/service-patterns';
import { PutImageServiceDto } from './_utils/dto/requests/put-image-service.dto';
import {
  GetImageServiceDto,
  ProjectServicesDto,
} from './_utils/dto/responses/get-image-service.dto';
import {
  ImageServiceLean,
  ImageServicesRepository,
} from './image-services.repository';
import {
  portHost,
  serviceValuesYaml,
} from './infrastructure/service-values-yaml';
import { ProjectDomain } from './project.domain';
import { ProjectDocument } from './project.schema';
import {
  ImageServiceSpec,
  ManifestStatus,
  ServicePort,
  Size,
} from './project.types';
import { fitsQuota, PROJECT_QUOTAS, projectUsage } from './sizes';

@Injectable()
export class ImageServicesService {
  private readonly logger = new Logger(ImageServicesService.name);
  private readonly previewDomain: string;

  constructor(
    private readonly repository: ImageServicesRepository,
    private readonly githubService: GitHubService,
    private readonly vault: VaultService,
    private readonly argoCdSync: ArgoCdSyncService,
    private readonly envReferences: EnvReferencesService,
    configService: ConfigService<EnvironmentVariables, true>,
  ) {
    this.previewDomain = `preview.${configService.get('DEPLOY_AGENT').K8S_BASE_DOMAIN}`;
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

  names = (projectId: string): Promise<string[]> =>
    this.repository
      .findByProject(projectId)
      .then((services) => services.map(({ name }) => name));

  /** Creates the service or replaces its definition; without `env`, it keeps the one it has. */
  put = async (
    project: ProjectDocument,
    name: string,
    dto: PutImageServiceDto,
    user: LogtoUserWithOrganizations,
  ): Promise<GetImageServiceDto> => {
    this.assertCanDeploy(project, user);
    const projectId = project._id.toString();
    const services = await this.repository.findByProject(projectId);
    const current = services.find((service) => service.name === name);
    const others = services.filter((service) => service !== current);

    const spec: ImageServiceSpec = {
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
    this.assertFits(project.size, [...others, spec]);
    // Resolved here: the pod reads its env straight from Vault.
    const env =
      dto.env &&
      (await this.envReferences.resolve(projectId, dto.env, {
        name,
        host: this.publicHosts(projectId, spec)[0] ?? null,
        branch: null,
      }));
    if (env) assertValidEnv(env);

    const secretsChanged = await this.writeEnv(projectId, name, env);
    // Recorded before the push: a service in git is always known here, so it can be deleted.
    await this.repository.put(projectId, spec, ManifestStatus.PENDING);
    const status = await this.publish(projectId, spec);
    const saved = await this.repository.put(projectId, spec, status);
    if (status === ManifestStatus.PUSHED) {
      this.argoCdSync.servicePublished(projectId, name, {
        // A failed push left the pod on the env before that call.
        secretsChanged:
          !!current?.envNames.length &&
          !!spec.envNames.length &&
          (secretsChanged || current.manifestStatus !== ManifestStatus.PUSHED),
      });
    }
    return this.toDto(saved);
  };

  /** Its volume goes with it: the StorageClass and the chart delete the data. */
  remove = async (project: ProjectDocument, name: string): Promise<void> => {
    const projectId = project._id.toString();
    const services = await this.repository.findByProject(projectId);
    if (!services.some((service) => service.name === name)) {
      throw new NotFoundException('SERVICE_NOT_FOUND');
    }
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
    await this.delete(projectId, name);
  };

  removeAll = async (projectId: string): Promise<void> => {
    for (const name of await this.names(projectId)) {
      await this.delete(projectId, name);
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

  private assertCanDeploy(
    project: ProjectDocument,
    user: LogtoUserWithOrganizations,
  ): void {
    const roles = user.selectedOrganizationRoles.map((role) => role.roleName);
    if (!ProjectDomain.from(project).canPush(user.id, roles)) {
      throw new ForbiddenException('PUSH_NOT_ALLOWED');
    }
  }

  private assertLinksExist(
    spec: ImageServiceSpec,
    others: ImageServiceLean[],
  ): void {
    const known = new Set(others.map((service) => service.name));
    const missing = spec.links.filter((link) => !known.has(link));
    if (missing.length) {
      throw new BadRequestException({
        code: 'LINK_NOT_FOUND',
        message: 'Create the linked services first.',
        services: missing,
      });
    }
  }

  // `auth` with a port `admin` and a service `auth-admin` would share a URL.
  private assertHostsAreFree(
    projectId: string,
    spec: ImageServiceSpec,
    others: ImageServiceLean[],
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
    services: Pick<ImageServiceSpec, 'size' | 'volume'>[],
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
    name: string,
    env?: Record<string, string>,
  ): Promise<boolean> {
    if (!env) return false;
    const path = vaultPaths.service(projectId, name);
    const previous = (await this.vault.read(path)) ?? {};
    if (isDeepStrictEqual(previous, env)) return false;
    if (Object.keys(env).length) await this.vault.write(path, env);
    else await this.vault.delete(path);
    return true;
  }

  /** A failure is recorded as the manifest status, not thrown: the same PUT retries it. */
  private async publish(
    projectId: string,
    spec: ImageServiceSpec,
  ): Promise<ManifestStatus> {
    try {
      await this.githubService.pushServiceValuesYaml(
        projectId,
        spec.name,
        serviceValuesYaml(projectId, spec, this.previewDomain),
      );
      return ManifestStatus.PUSHED;
    } catch (error) {
      this.logger.error(
        `Failed to push services/${spec.name}/values.yaml for project ${projectId}:`,
        error,
      );
      return ManifestStatus.FAILED;
    }
  }

  // Manifest first: a failure aborts while the record still allows a retry.
  private async delete(projectId: string, name: string): Promise<void> {
    await this.githubService.deleteServiceValuesYaml(projectId, name);
    await this.vault.delete(vaultPaths.service(projectId, name));
    await this.repository.delete(projectId, name);
  }

  private hostOf = (
    projectId: string,
    service: Pick<ImageServiceSpec, 'name' | 'ports'>,
    port: ServicePort,
  ): string =>
    portHost(projectId, service.name, service.ports, port, this.previewDomain);

  private publicHosts = (
    projectId: string,
    service: Pick<ImageServiceSpec, 'name' | 'ports'>,
  ): string[] =>
    service.ports
      .filter((port) => port.public)
      .map((port) => this.hostOf(projectId, service, port));

  private toDto = (service: ImageServiceLean): GetImageServiceDto => ({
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
