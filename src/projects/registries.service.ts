import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { VaultService } from 'src/_shared/vault/vault.service';
import { vaultPaths } from 'src/_utils/functions/project-keys.function';
import {
  DOCKER_HUB,
  parseImage,
} from './_utils/functions/image-reference.function';
import { PutRegistryDto } from './_utils/dto/requests/put-registry.dto';
import { GetRegistryDto } from './_utils/dto/responses/get-registry.dto';
import { ProjectDocument } from './project.schema';
import { ProjectsRepository } from './projects.repository';
import { ServicesService } from './services.service';

type Auths = Record<
  string,
  { username: string; password: string; auth: string }
>;

/**
 * The logins that pull the project's private images. All of them are one Docker
 * config in Vault, which ESO copies as is into the pull Secret of the services.
 */
@Injectable()
export class RegistriesService {
  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly servicesService: ServicesService,
    private readonly vault: VaultService,
  ) {}

  list = (project: ProjectDocument): GetRegistryDto[] =>
    project.registries
      .map(({ host, username }) => ({ host, username }))
      .sort((a, b) => a.host.localeCompare(b.host));

  put = async (
    project: ProjectDocument,
    host: string,
    { username, password }: PutRegistryDto,
  ): Promise<void> => {
    const projectId = project._id.toString();
    const auth = Buffer.from(`${username}:${password}`).toString('base64');
    // shortcut: two simultaneous changes may lose one, sending it again fixes it.
    await this.write(projectId, {
      ...(await this.read(projectId)),
      [configKey(host)]: { username, password, auth },
    });
    const others = project.registries.filter((entry) => entry.host !== host);
    const updated = await this.projectsRepository.setRegistries(projectId, [
      ...others,
      { host, username },
    ]);
    await this.servicesService.registryLoginChanged(updated, host);
  };

  // Its services would stop at their next restart: a leaked login is replaced, not deleted.
  remove = async (project: ProjectDocument, host: string): Promise<void> => {
    if (!project.registries.some((entry) => entry.host === host)) {
      throw new NotFoundException('REGISTRY_NOT_FOUND');
    }
    const projectId = project._id.toString();
    const services = await this.servicesService.usingRegistry(projectId, host);
    if (services.length) {
      throw new ConflictException({
        code: 'REGISTRY_IN_USE',
        message: 'Services still use an image of this registry.',
        services: services.map(({ name }) => name),
      });
    }
    const auths = await this.read(projectId);
    delete auths[configKey(host)];
    await this.write(projectId, auths);
    await this.projectsRepository.setRegistries(
      projectId,
      project.registries.filter((entry) => entry.host !== host),
    );
  };

  /** The Basic credentials for the image's registry, if the project has a login for it. */
  authFor = async (
    project: ProjectDocument,
    image: string,
  ): Promise<string | undefined> => {
    const { host } = parseImage(image);
    if (!project.registries.some((entry) => entry.host === host)) return;
    return (await this.read(project._id.toString()))[configKey(host)]?.auth;
  };

  private read = async (projectId: string): Promise<Auths> => {
    const stored = await this.vault.read(vaultPaths.registries(projectId));
    return stored
      ? (JSON.parse(stored.dockerconfigjson) as { auths: Auths }).auths
      : {};
  };

  private write = async (projectId: string, auths: Auths): Promise<void> => {
    const path = vaultPaths.registries(projectId);
    if (!Object.keys(auths).length) return this.vault.delete(path);
    await this.vault.write(path, {
      dockerconfigjson: JSON.stringify({ auths }),
    });
  };
}

// The key under which Docker and the kubelet look for a Docker Hub login.
const configKey = (host: string): string =>
  host === DOCKER_HUB ? 'https://index.docker.io/v1/' : host;
