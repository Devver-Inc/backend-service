import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/** What is left to do on one Argo Application, kept until it is done. Never holds a secret value. */
@Schema({ collection: 'argoSyncJobs', versionKey: false })
export class ArgoSyncJob {
  /** The Application's name: requests for the same one merge. */
  @Prop({ type: String, required: true })
  _id: string;

  @Prop({ required: true })
  projectId: string;

  /** Its manifest folder; null for the project's own Application. */
  @Prop({ type: String, default: null })
  service: string | null;

  /** The env in Vault changed: the pod must read it again. */
  @Prop({ default: false })
  reload: boolean;

  /** The registry login in Vault changed. */
  @Prop({ default: false })
  registry: boolean;

  /** Changes with each request, so one made during a run is not lost when that run ends. */
  @Prop({ required: true })
  version: string;

  @Prop({ required: true })
  runAt: Date;

  /** During a rollout two backends run. */
  @Prop({ default: () => new Date(0) })
  lockedUntil: Date;

  @Prop({ default: 0 })
  attempts: number;

  @Prop({ default: false })
  failed: boolean;
}

export const ArgoSyncJobSchema = SchemaFactory.createForClass(ArgoSyncJob);

ArgoSyncJobSchema.index({ failed: 1, runAt: 1 });
ArgoSyncJobSchema.index({ projectId: 1 });
