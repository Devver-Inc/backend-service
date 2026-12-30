export enum ManifestStatus {
  PENDING = 'pending',
  PUSHED = 'pushed',
  FAILED = 'failed',
}

export enum Size {
  S = 's',
  M = 'm',
  L = 'l',
}

export interface ServicePort {
  name: string;
  port: number;
  public: boolean;
}

export interface ServiceVolume {
  path: string;
  size: string;
}

/** The password lives only in Vault, under vaultPaths.registries(projectId). */
export interface RegistryLogin {
  host: string;
  username: string;
}

export interface ServiceSpec {
  name: string;
  /** null: the service runs the project's own code, in its agent. */
  image: string | null;
  size: Size;
  ports: ServicePort[];
  volume: ServiceVolume | null;
  links: string[];
  command: string[];
  args: string[];
  envNames: string[];
}

export enum OverlayCommentPermission {
  TEAM_ONLY = 'team_only',
  EMAIL_REQUIRED = 'email_required',
}

export interface OverlayAccessControl {
  commentPermission: OverlayCommentPermission;
}

export interface DeploymentConfig {
  manifestStatus: ManifestStatus;
}

export interface CreateProjectData {
  name: string;
  description?: string;
  size?: Size;
  teamMemberIds?: string[];
  overlayEnabled?: boolean;
  overlayAccessControl: OverlayAccessControl;
}

export interface UpdateProjectData {
  description?: string;
  size?: Size;
  overlayEnabled?: boolean;
  overlayAccessControl?: Partial<OverlayAccessControl>;
}

export interface CommentAuthorization {
  allowed: boolean;
  emailToPersist?: string;
}

export interface ProjectDomainProps {
  name: string;
  description?: string;
  organizationId: string;
  createdBy: string;
  size: Size;
  teamMemberIds: string[];
  overlayEnabled: boolean;
  overlayAccessControl: OverlayAccessControl;
  deploymentConfig?: DeploymentConfig;
}
