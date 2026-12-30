import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import {
  ManifestStatus,
  OverlayCommentPermission,
  RegistryLogin,
  Size,
} from './project.types';

export type ProjectDocument = HydratedDocument<Project>;

@Schema({ _id: false })
export class OverlayAccessControl {
  @Prop({
    type: String,
    enum: Object.values(OverlayCommentPermission),
    required: true,
  })
  commentPermission: OverlayCommentPermission;
}

export const OverlayAccessControlSchema =
  SchemaFactory.createForClass(OverlayAccessControl);

@Schema({ _id: false })
export class DeploymentConfig {
  @Prop({
    type: String,
    enum: Object.values(ManifestStatus),
    default: ManifestStatus.PENDING,
  })
  manifestStatus: ManifestStatus;
}

export const DeploymentConfigSchema =
  SchemaFactory.createForClass(DeploymentConfig);

@Schema({ timestamps: true })
export class Project {
  @Prop({ required: true, minlength: 1, maxlength: 128 })
  name: string;

  @Prop({ maxlength: 256 })
  description?: string;

  @Prop({ required: true })
  organizationId: string;

  @Prop({ required: true })
  createdBy: string;

  @Prop({ type: String, enum: Object.values(Size), default: Size.S })
  size: Size;

  @Prop({ type: [String], default: [] })
  teamMemberIds: string[];

  /** Names only: each value lives in Vault, under vaultPaths.secret(projectId, name). */
  @Prop({ type: [String], default: [] })
  secretNames: string[];

  @Prop({ type: [Object], default: [] })
  registries: RegistryLogin[];

  @Prop({ type: Boolean, default: true })
  overlayEnabled: boolean;

  @Prop({ type: OverlayAccessControlSchema, required: true })
  overlayAccessControl: OverlayAccessControl;

  @Prop({ type: DeploymentConfigSchema, required: false })
  deploymentConfig?: DeploymentConfig;

  createdAt: Date;
  updatedAt: Date;
}

export const ProjectSchema = SchemaFactory.createForClass(Project);

ProjectSchema.index({ organizationId: 1 });
ProjectSchema.index({ createdBy: 1 });
ProjectSchema.index({ organizationId: 1, createdAt: -1 });
ProjectSchema.index({ organizationId: 1, name: 1 }, { unique: true });
