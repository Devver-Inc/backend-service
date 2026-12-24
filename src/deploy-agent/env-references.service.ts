import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { VaultService } from 'src/_shared/vault/vault.service';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import { vaultPaths } from 'src/_utils/functions/project-keys.function';
import { ServicesRepository } from 'src/projects/services.repository';
import { portHost } from 'src/projects/infrastructure/service-values-yaml';
import { branchHost } from './_utils/functions/branch-host.function';
import { DeployAgentRepository } from './deploy-agent.repository';

const REFERENCE =
  /\$\{(?:secret\.([A-Za-z_][A-Za-z0-9_]*)|([a-z][a-z0-9-]*)\.url)\}/g;
const DEFAULT_BRANCH = 'main';

type Env = Record<string, string>;

/** Who the env is for: `${<its own name>.url}` is its own URL, even before it runs. */
export interface EnvOwner {
  name: string;
  host: string | null;
  branch: string | null;
}

const references = (env: Env) =>
  Object.values(env).flatMap((value) => [...value.matchAll(REFERENCE)]);

export const hasReferences = (env: Env): boolean => references(env).length > 0;

/**
 * Replaces `${secret.NAME}` and `${<service>.url}` in env values. A service's
 * URL is its public port for an image, else its branch URL on the same branch,
 * else on `main`. Stored envs keep the references: each use reads the current values.
 */
@Injectable()
export class EnvReferencesService {
  private readonly logger = new Logger(EnvReferencesService.name);
  private readonly previewDomain: string;

  constructor(
    private readonly deployAgentRepository: DeployAgentRepository,
    private readonly servicesRepository: ServicesRepository,
    private readonly vault: VaultService,
    configService: ConfigService<EnvironmentVariables, true>,
  ) {
    this.previewDomain = `preview.${configService.get('DEPLOY_AGENT').K8S_BASE_DOMAIN}`;
  }

  resolve = async (
    projectId: string,
    env: Env,
    owner: EnvOwner,
  ): Promise<Env> => {
    const { resolved, secrets, services } = await this.replace(
      projectId,
      env,
      owner,
    );
    if (secrets.length) {
      throw new BadRequestException({
        code: 'SECRET_NOT_FOUND',
        message: 'The env uses secrets the project does not have.',
        names: secrets,
      });
    }
    if (services.length) {
      throw new BadRequestException({
        code: 'SERVICE_URL_NOT_FOUND',
        message:
          'The env uses the URL of services with no public port, and no deployment on this branch or on main.',
        names: services,
      });
    }
    return resolved;
  };

  /** For what already runs: a reference that no longer exists is left as written. */
  resolveKnown = async (
    projectId: string,
    env: Env,
    owner: EnvOwner,
  ): Promise<Env> => {
    const { resolved, secrets, services } = await this.replace(
      projectId,
      env,
      owner,
    );
    const missing = [...secrets, ...services];
    if (missing.length) {
      this.logger.warn(
        `${owner.name} of project ${projectId} uses missing references: ${missing.join(', ')}`,
      );
    }
    return resolved;
  };

  private async replace(
    projectId: string,
    env: Env,
    owner: EnvOwner,
  ): Promise<{ resolved: Env; secrets: string[]; services: string[] }> {
    const found = references(env);
    const secretNames = [...new Set(found.flatMap(([, name]) => name ?? []))];
    const serviceNames = [
      ...new Set(found.flatMap(([, , name]) => name ?? [])),
    ];
    const secrets = new Map(
      await Promise.all(
        secretNames.map(
          async (name) =>
            [
              name,
              (await this.vault.read(vaultPaths.secret(projectId, name)))
                ?.value,
            ] as const,
        ),
      ),
    );
    const urls = await this.urls(projectId, serviceNames, owner);
    return {
      resolved: Object.fromEntries(
        Object.entries(env).map(([key, value]) => [
          key,
          value.replace(
            REFERENCE,
            (reference: string, secret?: string, service?: string) =>
              (secret ? secrets.get(secret) : urls.get(service!)) ?? reference,
          ),
        ]),
      ),
      secrets: secretNames.filter((name) => secrets.get(name) === undefined),
      services: serviceNames.filter((name) => !urls.has(name)),
    };
  }

  private async urls(
    projectId: string,
    names: string[],
    owner: EnvOwner,
  ): Promise<Map<string, string>> {
    const urls = new Map<string, string>();
    if (!names.length) return urls;
    const [services, ready] = await Promise.all([
      this.servicesRepository.findByProject(projectId),
      this.deployAgentRepository.findDeployments({
        projectId,
        status: 'ready',
      }),
    ]);
    const hostOf = (branch: string, service: string) =>
      branchHost(branch, service, projectId, this.previewDomain);
    const served = new Set(
      ready.flatMap((d) =>
        d.branch && !d.service?.worker ? hostOf(d.branch, d.serviceName) : [],
      ),
    );
    for (const name of names) {
      const image = services.find((s) => s.image && s.name === name);
      const port = image?.ports.find((candidate) => candidate.public);
      const host =
        name === owner.name
          ? owner.host
          : image
            ? port &&
              portHost(projectId, name, image.ports, port, this.previewDomain)
            : [owner.branch ?? DEFAULT_BRANCH, DEFAULT_BRANCH]
                .map((branch) => hostOf(branch, name))
                .find((candidate) => served.has(candidate));
      if (host) urls.set(name, `https://${host}`);
    }
    return urls;
  }
}
