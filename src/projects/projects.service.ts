import { isDeepStrictEqual } from 'node:util';
import { ArgoCdSyncService } from 'src/argocd/argocd-sync.service';
import {
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { toPaginatedDto } from 'src/_utils/pagination/pagination.mapper';
import { PaginationDto } from 'src/_utils/pagination/responses/pagination.dto';
import { GitHubService } from 'src/_shared/github/github.service';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import { VaultService } from 'src/_shared/vault/vault.service';
import {
  agentToken,
  vaultPaths,
} from 'src/_utils/functions/project-keys.function';
import { DeployAgentService } from 'src/deploy-agent/deploy-agent.service';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { LogtoRequests } from 'src/logto/logto.requests';
import { ProjectsPaginatedQueryDto } from './_utils/dto/query/projects-paginated-query.dto';
import { AddTeamMembersDto } from './_utils/dto/requests/add-team-members.dto';
import { CreateProjectDto } from './_utils/dto/requests/create-project.dto';
import { UpdateProjectDto } from './_utils/dto/requests/update-project.dto';
import { GetProjectDto } from './_utils/dto/responses/get-project.dto';
import { GetProjectLightDto } from './_utils/dto/responses/get-project-light.dto';
import { ProjectsExceptions } from './_utils/errors/projects-exceptions';
import { ProjectDomain } from './project.domain';
import { ProjectsMapper } from './project.mapper';
import { ProjectDocument } from './project.schema';
import { ManifestStatus, OverlayAccessControl } from './project.types';
import { ProjectLean, ProjectsRepository } from './projects.repository';
import { ProjectValuesYamlGenerator } from './infrastructure/project-values-yaml.generator';
import { ServicesService } from './services.service';

const MAX_PROJECTS_PER_ORGANIZATION = 20;

@Injectable()
export class ProjectsService {
  private readonly logger = new Logger(ProjectsService.name);

  constructor(
    private readonly projectsRepository: ProjectsRepository,
    private readonly projectsMapper: ProjectsMapper,
    private readonly logtoRequests: LogtoRequests,
    private readonly exceptions: ProjectsExceptions,
    private readonly githubService: GitHubService,
    private readonly configService: ConfigService<EnvironmentVariables, true>,
    private readonly vault: VaultService,
    private readonly yamlGenerator: ProjectValuesYamlGenerator,
    private readonly services: ServicesService,
    @Inject(forwardRef(() => DeployAgentService))
    private readonly deployAgentService: DeployAgentService,
    private readonly argoCdSync: ArgoCdSyncService,
  ) {}

  async createProject(
    dto: CreateProjectDto,
    user: LogtoUserWithOrganizations,
  ): Promise<GetProjectLightDto> {
    const organization = user.currentOrganization;

    await this.validateTeamMembersInOrganization(
      organization.id,
      dto.teamMemberIds,
    );

    const project = await this.projectsRepository.create(
      ProjectDomain.create(dto, organization.id, user.id),
    );
    const projectId = project._id.toString();
    // Counted once created, so that parallel requests cannot pass together.
    const count = await this.projectsRepository.countByOrganization(
      organization.id,
    );
    if (count > MAX_PROJECTS_PER_ORGANIZATION) {
      await this.projectsRepository.deleteById(projectId);
      throw this.exceptions.TOO_MANY_PROJECTS;
    }
    const { published } = await this.publishProjectManifest(
      project,
      organization,
    );
    if (published) {
      await this.argoCdSync.projectPublished(projectId, {
        created: true,
        secretsChanged: false,
      });
    }
    return this.projectsMapper.toProjectLightDto(project);
  }

  findProjectById = (projectId: string): Promise<ProjectDocument> =>
    this.projectsRepository.findById(projectId);

  getOverlayAccess = (projectId: string): Promise<OverlayAccessControl> =>
    this.projectsRepository
      .findById(projectId)
      .then(({ overlayAccessControl }) => ({
        commentPermission: overlayAccessControl.commentPermission,
      }));

  findByProjectAndOrganizationId = (
    projectId: string,
    organizationId: string,
  ): Promise<ProjectDocument> =>
    this.projectsRepository.findByProjectAndOrganizationId(
      projectId,
      organizationId,
    );

  /** Every project of the organization the user may open, unpaginated. */
  listAccessible = (user: LogtoUserWithOrganizations): Promise<ProjectLean[]> =>
    this.projectsRepository.findAllOfOrganization(
      user.currentOrganization.id,
      user.isAdmin ? undefined : user.id,
    );

  async getProjects(
    user: LogtoUserWithOrganizations,
    query: ProjectsPaginatedQueryDto,
  ): Promise<PaginationDto<GetProjectLightDto[]>> {
    const organizationId = user.currentOrganization.id;

    const { projects, totalCount } = user.isAdmin
      ? await this.projectsRepository.findByOrganizationId(
          organizationId,
          query,
        )
      : await this.projectsRepository.findByOrganizationAndMember(
          organizationId,
          user.id,
          query,
        );

    return toPaginatedDto(
      projects,
      query,
      totalCount,
      this.projectsMapper.toProjectLightDto,
    );
  }

  async getProjectById(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<GetProjectDto> {
    const project = await this.getProjectWithAccessCheck(projectId, user);
    return this.toFullProjectDto(project);
  }

  async updateProject(
    projectId: string,
    dto: UpdateProjectDto,
    user: LogtoUserWithOrganizations,
  ): Promise<GetProjectDto> {
    const project = await this.getProjectWithAccessCheck(projectId, user);
    if (dto.size) await this.services.assertProjectFits(projectId, dto.size);
    const { overlayEnabled } = project;
    const updated = await this.updateAndSave(project, (d) => d.update(dto));
    if (updated.overlayEnabled !== overlayEnabled) {
      await this.services.republishCode(updated);
    }

    const { published, secretsChanged } = await this.publishProjectManifest(
      updated,
      user.currentOrganization,
    );
    if (published) {
      await this.argoCdSync.projectPublished(projectId, {
        created: false,
        secretsChanged,
      });
      if (secretsChanged) await this.services.reloadCode(updated);
    }

    return this.toFullProjectDto(updated);
  }

  async deleteProject(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<void> {
    await this.getProjectWithAccessCheck(projectId, user);
    await this.deleteProjectCascade(projectId);
  }

  /**
   * Manifests first: a failure aborts before anything else is gone. Removing
   * values.yaml deletes the Argo app and the p-<id> namespace with the agent.
   */
  async deleteProjectCascade(projectId: string): Promise<void> {
    const { secretNames } = await this.projectsRepository.findById(projectId);
    await this.services.removeAll(projectId);
    await this.githubService.deleteValuesYaml(projectId);

    await this.deployAgentService.deleteProjectState(projectId);
    await this.projectsRepository.deleteComments(projectId);
    await this.projectsRepository.deleteUsage(projectId);
    for (const name of secretNames) {
      await this.vault.delete(vaultPaths.secret(projectId, name));
    }
    await this.vault.delete(vaultPaths.registries(projectId));
    await this.vault.delete(vaultPaths.agent(projectId));
    await this.argoCdSync.projectDeleted(projectId);
    await this.projectsRepository.deleteById(projectId);
    this.logger.log(`Project ${projectId} deleted`);
  }

  async deleteOrganizationProjects(organizationId: string): Promise<void> {
    for (const projectId of await this.projectsRepository.findIdsByOrganization(
      organizationId,
    )) {
      await this.deleteProjectCascade(projectId);
    }
  }

  async addTeamMembers(
    projectId: string,
    dto: AddTeamMembersDto,
    user: LogtoUserWithOrganizations,
  ): Promise<GetProjectDto> {
    const organizationId = user.currentOrganization.id;
    const project = await this.getProjectWithAccessCheck(projectId, user);

    await this.validateTeamMembersInOrganization(organizationId, dto.userIds);

    const updated = await this.updateAndSave(project, (d) =>
      d.addTeamMembers(dto.userIds),
    );
    return this.toFullProjectDto(updated);
  }

  async removeTeamMember(
    projectId: string,
    userId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<GetProjectDto> {
    const project = await this.getProjectWithAccessCheck(projectId, user);
    const domain = ProjectDomain.from(project);

    if (!domain.isTeamMember(userId)) {
      throw this.exceptions.USER_NOT_TEAM_MEMBER;
    }

    const updated = await this.updateAndSave(project, (d) =>
      d.removeTeamMember(userId),
    );
    return this.toFullProjectDto(updated);
  }

  async assertProjectAccess(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<ProjectDocument> {
    return this.getProjectWithAccessCheck(projectId, user);
  }

  async assertCanPush(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<ProjectDocument> {
    const project = await this.getProjectWithAccessCheck(projectId, user);
    const roles = user.selectedOrganizationRoles.map((role) => role.roleName);
    if (!ProjectDomain.from(project).canPush(user.id, roles)) {
      throw new ForbiddenException('PUSH_NOT_ALLOWED');
    }
    return project;
  }

  private async getProjectWithAccessCheck(
    projectId: string,
    user: LogtoUserWithOrganizations,
  ): Promise<ProjectDocument> {
    const organizationId = user.currentOrganization.id;
    const project =
      await this.projectsRepository.findByProjectAndOrganizationId(
        projectId,
        organizationId,
      );
    const domain = ProjectDomain.from(project);

    if (!user.isAdmin && !domain.isTeamMember(user.id)) {
      throw this.exceptions.PROJECT_ACCESS_DENIED;
    }

    return project;
  }

  private async validateTeamMembersInOrganization(
    organizationId: string,
    userIds?: string[],
  ): Promise<void> {
    if (!userIds?.length) {
      return;
    }

    const members =
      await this.logtoRequests.getAllOrganizationMembers(organizationId);

    const foundIds = new Set(members.map((m) => m.id));
    const invalidIds = userIds.filter((id) => !foundIds.has(id));

    if (invalidIds.length > 0) {
      throw this.exceptions.SOME_MEMBERS_NOT_IN_ORGANIZATION;
    }
  }

  /** Vault first, then git (infra rule). `secretsChanged` tells an existing project's agent must restart. */
  private async publishProjectManifest(
    project: ProjectDocument,
    organization: { id: string; name: string },
  ): Promise<{ published: boolean; secretsChanged: boolean }> {
    const projectId = project._id.toString();
    try {
      const deployAgentConfig = this.configService.get('DEPLOY_AGENT', {
        infer: true,
      });
      const secrets = {
        DEVVER_SECRET: agentToken(
          deployAgentConfig.DEPLOY_AGENT_SECRET,
          projectId,
        ),
      };
      const previous = await this.vault.read(vaultPaths.agent(projectId));
      await this.vault.write(vaultPaths.agent(projectId), secrets);
      await this.githubService.pushValuesYaml(
        projectId,
        this.yamlGenerator.generateAppValues(
          {
            id: projectId,
            name: project.name,
            size: project.size,
          },
          organization,
        ),
      );
      await this.projectsRepository.updateDeploymentManifestStatus(
        projectId,
        ManifestStatus.PUSHED,
      );
      this.logger.log(`values.yaml pushed for project ${projectId}`);
      return {
        published: true,
        secretsChanged: !isDeepStrictEqual(previous ?? {}, secrets),
      };
    } catch (error) {
      this.logger.error(
        `Failed to publish project ${projectId} (Vault or GitHub):`,
        error,
      );
      await this.projectsRepository.updateDeploymentManifestStatus(
        projectId,
        ManifestStatus.FAILED,
      );
      return { published: false, secretsChanged: false };
    }
  }

  private async updateAndSave(
    project: ProjectDocument,
    updater: (domain: ProjectDomain) => ProjectDomain,
  ): Promise<ProjectDocument> {
    const domain = ProjectDomain.from(project);
    const updated = updater(domain);
    Object.assign(project, updated);
    return this.projectsRepository.save(project);
  }

  private async toFullProjectDto(
    project: ProjectDocument,
  ): Promise<GetProjectDto> {
    const [createdBy, { members: teamMembers }] = await Promise.all([
      this.logtoRequests.fetchUserSafe(project.createdBy),
      project.teamMemberIds.length
        ? this.logtoRequests
            .getAllOrganizationMembers(project.organizationId)
            .then((members) => ({
              members: members.filter((m) =>
                project.teamMemberIds.includes(m.id),
              ),
            }))
        : Promise.resolve({ members: [] }),
    ]);

    return this.projectsMapper.toProjectDto(project, createdBy, teamMembers);
  }
}
