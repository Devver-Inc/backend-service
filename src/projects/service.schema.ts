import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { HydratedDocument } from 'mongoose';
import {
  ManifestStatus,
  ServicePort,
  ServiceVolume,
  Size,
} from './project.types';

export type ServiceDocument = HydratedDocument<Service>;

/**
 * One pod of the project: a Docker image (a database, Logto…), or with no
 * image the agent running every deployment of that code service. An image's
 * env values live only in Vault, under vaultPaths.service(projectId, name).
 */
@Schema({ timestamps: true, collection: 'services' })
export class Service {
  @Prop({ required: true })
  projectId: string;

  /** Also its DNS name inside the project: `db:5432`. */
  @Prop({ required: true })
  name: string;

  @Prop({ type: String, default: null })
  image: string | null;

  @Prop({ type: String, enum: Object.values(Size), required: true })
  size: Size;

  @Prop({ type: [Object], default: [] })
  ports: ServicePort[];

  /** Set at creation: a StatefulSet's volume claim cannot change afterwards. */
  @Prop({ type: Object, default: null })
  volume: ServiceVolume | null;

  @Prop({ type: [String], default: [] })
  links: string[];

  @Prop({ type: [String], default: [] })
  command: string[];

  @Prop({ type: [String], default: [] })
  args: string[];

  @Prop({ type: [String], default: [] })
  envNames: string[];

  @Prop({
    type: String,
    enum: Object.values(ManifestStatus),
    default: ManifestStatus.PENDING,
  })
  manifestStatus: ManifestStatus;

  createdAt: Date;
  updatedAt: Date;
}

export const ServiceSchema = SchemaFactory.createForClass(Service);

ServiceSchema.index({ projectId: 1, name: 1 }, { unique: true });
