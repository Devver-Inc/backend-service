import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

const KEPT_SECONDS = 400 * 24 * 3600;

/** One deploy, ended: a deployment has several when it is amended. */
@Schema({ collection: 'deploymentRuns' })
export class DeploymentRun {
  @Prop({ required: true })
  projectId: string;

  @Prop({ required: true })
  deploymentId: string;

  @Prop({ required: true })
  serviceName: string;

  @Prop({ required: true })
  commit: string;

  @Prop({ type: String, default: null })
  branch: string | null;

  @Prop({ required: true })
  amended: boolean;

  @Prop({ required: true })
  succeeded: boolean;

  /** The phase that failed, and the agent's error code. */
  @Prop({ type: String, default: null })
  stage: string | null;

  @Prop({ type: String, default: null })
  code: string | null;

  /** Milliseconds of each phase that ended. */
  @Prop({ type: Object, default: {} })
  phases: Record<string, number>;

  @Prop({ required: true })
  durationMs: number;

  @Prop({ required: true, expires: KEPT_SECONDS })
  startedAt: Date;
}

export const DeploymentRunSchema = SchemaFactory.createForClass(DeploymentRun);

DeploymentRunSchema.index({ projectId: 1, startedAt: -1 });
