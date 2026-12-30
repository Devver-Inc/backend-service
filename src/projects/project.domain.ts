import { UserRoleEnum } from 'src/logto/_utils/enums/permissions.enum';
import {
  CommentAuthorization,
  CreateProjectData,
  DeploymentConfig,
  ManifestStatus,
  OverlayAccessControl,
  OverlayCommentPermission,
  ProjectDomainProps,
  Size,
  UpdateProjectData,
} from './project.types';

export class ProjectDomain {
  readonly name: string;
  readonly description?: string;
  readonly organizationId: string;
  readonly createdBy: string;
  readonly size: Size;
  readonly teamMemberIds: string[];
  readonly overlayEnabled: boolean;
  readonly overlayAccessControl: OverlayAccessControl;
  readonly deploymentConfig?: DeploymentConfig;

  private constructor(props: ProjectDomainProps) {
    this.name = props.name;
    this.description = props.description;
    this.organizationId = props.organizationId;
    this.createdBy = props.createdBy;
    this.size = props.size;
    this.teamMemberIds = props.teamMemberIds;
    this.overlayEnabled = props.overlayEnabled;
    this.overlayAccessControl = props.overlayAccessControl;
    this.deploymentConfig = props.deploymentConfig;
  }

  static create(
    dto: CreateProjectData,
    organizationId: string,
    userId: string,
  ): ProjectDomain {
    const deploymentConfig: DeploymentConfig = {
      manifestStatus: ManifestStatus.PENDING,
    };

    return new ProjectDomain({
      name: dto.name,
      description: dto.description,
      organizationId,
      createdBy: userId,
      size: dto.size ?? Size.S,
      teamMemberIds: dto.teamMemberIds ?? [],
      overlayEnabled: dto.overlayEnabled ?? true,
      overlayAccessControl: dto.overlayAccessControl,
      deploymentConfig,
    });
  }

  static from(props: ProjectDomainProps): ProjectDomain {
    return new ProjectDomain(props);
  }

  isTeamMember(userId: string): boolean {
    return this.teamMemberIds.includes(userId);
  }

  /** Deploy and git push: org admins, or developers on the project's team. */
  canPush(userId: string, orgRoleNames: readonly string[]): boolean {
    if (orgRoleNames.includes(UserRoleEnum.ADMIN)) return true;
    return (
      orgRoleNames.includes(UserRoleEnum.DEVELOPER) && this.isTeamMember(userId)
    );
  }

  authorizeRead(userId: string | undefined, isAdmin: boolean): boolean {
    const isTeamMember = userId !== undefined && this.isTeamMember(userId);

    switch (this.overlayAccessControl.commentPermission) {
      case OverlayCommentPermission.TEAM_ONLY:
        return isAdmin || isTeamMember;
      case OverlayCommentPermission.EMAIL_REQUIRED:
        return isAdmin || isTeamMember || this.overlayEnabled;
      default:
        return false;
    }
  }

  authorizeComment(
    userId: string | undefined,
    isAdmin: boolean,
    providedEmail?: string,
  ): CommentAuthorization {
    const isTeamMember = userId !== undefined && this.isTeamMember(userId);

    switch (this.overlayAccessControl.commentPermission) {
      case OverlayCommentPermission.TEAM_ONLY:
        if (isAdmin || isTeamMember) return { allowed: true };
        return { allowed: false };

      case OverlayCommentPermission.EMAIL_REQUIRED:
        if (isAdmin || isTeamMember) return { allowed: true };
        if (!this.overlayEnabled || !providedEmail) return { allowed: false };
        return { allowed: true, emailToPersist: providedEmail };

      default:
        return { allowed: false };
    }
  }

  addTeamMembers(userIds: string[]): ProjectDomain {
    const existingIds = new Set(this.teamMemberIds);
    const newIds = userIds.filter((id) => !existingIds.has(id));

    return new ProjectDomain({
      ...this,
      teamMemberIds: [...this.teamMemberIds, ...newIds],
    });
  }

  removeTeamMember(userId: string): ProjectDomain {
    return new ProjectDomain({
      ...this,
      teamMemberIds: this.teamMemberIds.filter((id) => id !== userId),
    });
  }

  update(dto: UpdateProjectData): ProjectDomain {
    return new ProjectDomain({
      ...this,
      description: dto.description ?? this.description,
      size: dto.size ?? this.size,
      overlayEnabled: dto.overlayEnabled ?? this.overlayEnabled,
      overlayAccessControl: dto.overlayAccessControl
        ? { ...this.overlayAccessControl, ...dto.overlayAccessControl }
        : this.overlayAccessControl,
    });
  }
}
