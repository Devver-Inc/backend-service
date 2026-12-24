import { Injectable, NotFoundException } from '@nestjs/common';
import { VaultService } from 'src/_shared/vault/vault.service';
import { vaultPaths } from 'src/_utils/functions/project-keys.function';
import { ProjectDocument } from './project.schema';
import { ProjectsRepository } from './projects.repository';

/** The project's secrets, used in an env as `${secret.NAME}` (see EnvReferencesService). */
@Injectable()
export class SecretsService {
  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly vault: VaultService,
  ) {}

  list = (project: ProjectDocument): string[] =>
    [...project.secretNames].sort();

  put = async (
    projectId: string,
    name: string,
    value: string,
  ): Promise<void> => {
    await this.vault.write(vaultPaths.secret(projectId, name), { value });
    await this.projectsRepository.addSecretName(projectId, name);
  };

  // The name last: a failure in Vault leaves it listed, so it can be retried.
  remove = async (project: ProjectDocument, name: string): Promise<void> => {
    if (!project.secretNames.includes(name)) {
      throw new NotFoundException('SECRET_NOT_FOUND');
    }
    const projectId = project._id.toString();
    await this.vault.delete(vaultPaths.secret(projectId, name));
    await this.projectsRepository.removeSecretName(projectId, name);
  };
}
