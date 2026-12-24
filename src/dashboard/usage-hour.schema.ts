import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

const KEPT_SECONDS = 400 * 24 * 3600;

/** What one service used during one hour: Prometheus forgets after ten days. */
@Schema({ collection: 'usageHours', versionKey: false })
export class UsageHour {
  @Prop({ required: true })
  projectId: string;

  @Prop({ required: true })
  service: string;

  /** Its start. */
  @Prop({ required: true, expires: KEPT_SECONDS })
  hour: Date;

  @Prop({ required: true })
  upMinutes: number;

  /** Out of these: less than 60 when it was created or stopped during the hour. */
  @Prop({ required: true })
  expectedMinutes: number;

  @Prop({ required: true })
  memoryGiHours: number;

  @Prop({ required: true })
  cpuHours: number;

  @Prop({ required: true })
  requests: number;

  @Prop({ required: true })
  errorCount: number;

  @Prop({ required: true })
  networkGib: number;
}

export const UsageHourSchema = SchemaFactory.createForClass(UsageHour);

UsageHourSchema.index({ projectId: 1, service: 1, hour: 1 }, { unique: true });
UsageHourSchema.index({ projectId: 1, hour: 1 });
