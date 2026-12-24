import { ApiProperty, ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { IsIn, IsOptional } from 'class-validator';
import { UsageDto } from 'src/projects/_utils/dto/responses/get-service.dto';
import { Size } from 'src/projects/project.types';

export const RANGES = ['24h', '7d', '30d'] as const;
export type Range = (typeof RANGES)[number];

export class DashboardQueryDto {
  @ApiPropertyOptional({ enum: RANGES, default: '24h' })
  @IsOptional()
  @IsIn(RANGES)
  range?: Range;
}

export const STATES = [
  'up',
  'down',
  'starting',
  'stopped',
  'empty',
  'unknown',
] as const;
export type State = (typeof STATES)[number];

const STATE = {
  enum: STATES,
  description:
    'empty: nothing deployed yet; stopped: by a user; unknown: no metrics',
};

export const ALERT_CODES = [
  'SERVICE_DOWN',
  'MEMORY_HIGH',
  'DISK_HIGH',
  'RESTARTS',
  'ERRORS_HIGH',
  'OLD_DEPLOYMENTS',
] as const;

export class AlertDto {
  @ApiProperty({
    enum: ALERT_CODES,
    description:
      'value is a ratio (0.92) for MEMORY_HIGH, DISK_HIGH and ERRORS_HIGH, a number of restarts in the last hour for RESTARTS, MiB held by old deployments for OLD_DEPLOYMENTS',
  })
  code: (typeof ALERT_CODES)[number];

  @ApiProperty({ enum: ['critical', 'warning'] })
  severity: 'critical' | 'warning';

  @ApiProperty({ example: 'web' })
  service: string;

  @ApiProperty({ nullable: true, example: 0.92 })
  value: number | null;

  @ApiPropertyOptional({
    description: 'OLD_DEPLOYMENTS: the ones that run',
    type: [String],
  })
  deploymentIds?: string[];
}

export class UsedDto {
  @ApiProperty({ nullable: true, example: 610 })
  memoryMi: number | null;

  @ApiProperty({ nullable: true, example: 120 })
  cpuMillis: number | null;
}

export class ProjectUsageDto {
  @ApiProperty({ type: () => UsedDto, description: 'Now, without our agent' })
  used: UsedDto;

  @ApiProperty({ type: () => UsageDto, description: 'By the service sizes' })
  reserved: UsageDto;

  @ApiProperty({ type: () => UsageDto, description: 'From the project size' })
  quota: UsageDto;
}

export class TrafficDto {
  @ApiProperty({ example: 42.5 })
  requestsPerMinute: number;

  @ApiProperty({ example: 0.01, description: 'Share of 5xx answers' })
  errorRate: number;

  @ApiProperty({ nullable: true, example: 180 })
  p95Ms: number | null;
}

export class ServiceLiveDto {
  @ApiProperty({ example: 'web' })
  name: string;

  @ApiProperty({ enum: ['code', 'image'] })
  kind: 'code' | 'image';

  @ApiProperty({ enum: Size })
  size: Size;

  @ApiProperty(STATE)
  state: State;

  @ApiProperty({ type: () => UsedDto })
  used: UsedDto;

  @ApiProperty({ type: () => UsageDto })
  reserved: UsageDto;

  @ApiProperty({
    nullable: true,
    example: 1.8,
    description: 'Code services only: an image volume cannot be measured',
  })
  diskUsedGi: number | null;

  @ApiProperty({
    type: () => TrafficDto,
    nullable: true,
    description: 'Last 5 minutes; null without public traffic',
  })
  traffic: TrafficDto | null;

  @ApiProperty({ nullable: true, example: 2048 })
  networkBytesPerSecond: number | null;
}

export class DeploymentLiveDto {
  @ApiProperty()
  deploymentId: string;

  @ApiProperty({ example: 'web' })
  service: string;

  @ApiProperty({ nullable: true, example: 'main' })
  branch: string | null;

  @ApiProperty({ nullable: true })
  displayName: string | null;

  @ApiProperty({
    description: 'The latest of its branch: the one its branch URL serves',
  })
  current: boolean;

  @ApiProperty(STATE)
  state: State;

  @ApiProperty({ type: () => UsedDto })
  used: UsedDto;
}

export class DeployingDto {
  @ApiProperty()
  deploymentId: string;

  @ApiProperty({ example: 'web' })
  service: string;

  @ApiProperty({ nullable: true, example: 'main' })
  branch: string | null;

  @ApiProperty()
  amended: boolean;

  @ApiProperty({ example: 'build', description: 'The phase running now' })
  stage: string;

  @ApiProperty()
  startedAt: Date;
}

export class RecentDeployDto {
  @ApiProperty()
  deploymentId: string;

  @ApiProperty({ example: 'web' })
  service: string;

  @ApiProperty({ nullable: true, example: 'main' })
  branch: string | null;

  @ApiProperty()
  commit: string;

  @ApiProperty()
  amended: boolean;

  @ApiProperty()
  succeeded: boolean;

  @ApiProperty({ nullable: true, example: 'install' })
  failedStage: string | null;

  @ApiProperty({ nullable: true, example: 'INSTALL_FAILED' })
  code: string | null;

  @ApiProperty({ example: 41_200 })
  durationMs: number;

  @ApiProperty({ example: { checkout: 200, install: 9000, build: 30000 } })
  phases: Record<string, number>;

  @ApiProperty()
  startedAt: Date;
}

/** What changes while someone looks; the stream sends the changed fields only. */
export class LiveDto {
  @ApiProperty({
    ...STATE,
    description:
      'down when one of its services is, on `main` for a code service',
  })
  state: State;

  @ApiProperty({ type: () => ProjectUsageDto })
  usage: ProjectUsageDto;

  @ApiProperty({ type: () => ServiceLiveDto, isArray: true })
  services: ServiceLiveDto[];

  @ApiProperty({
    type: () => DeploymentLiveDto,
    isArray: true,
    description: 'Every ready deployment',
  })
  deployments: DeploymentLiveDto[];

  @ApiProperty({ type: () => AlertDto, isArray: true })
  alerts: AlertDto[];

  @ApiProperty({ type: () => DeployingDto, isArray: true })
  deploying: DeployingDto[];

  @ApiProperty({
    type: () => RecentDeployDto,
    isArray: true,
    description: 'The last 10 ended',
  })
  recentDeploys: RecentDeployDto[];
}

export class LiveUpdateDto extends PartialType(LiveDto) {}

export class AvailabilityDto {
  @ApiProperty({
    nullable: true,
    example: 'web',
    description: 'null: the whole project, all its services together',
  })
  service: string | null;

  @ApiProperty({
    nullable: true,
    example: 0.9987,
    description: 'Share of the time up; null before the first full hour',
  })
  last24h: number | null;

  @ApiProperty({ nullable: true, example: 0.9991 })
  last7d: number | null;

  @ApiProperty({ nullable: true, example: 0.9995 })
  last30d: number | null;
}

export class IncidentDto {
  @ApiProperty({ example: 'web' })
  service: string;

  @ApiProperty({ description: 'Start of the first hour concerned' })
  from: Date;

  @ApiProperty({ description: 'End of the last hour concerned' })
  to: Date;

  @ApiProperty({ example: 7.5 })
  downMinutes: number;
}

export class PointDto {
  @ApiProperty()
  at: Date;

  @ApiProperty({ example: 610, description: 'Average' })
  memoryMi: number;

  @ApiProperty({ example: 120, description: 'Average' })
  cpuMillis: number;

  @ApiProperty({ example: 340 })
  requests: number;

  @ApiProperty({ example: 2 })
  errors: number;
}

export class ServiceSeriesDto {
  @ApiProperty({ example: 'web' })
  service: string;

  @ApiProperty({ type: () => PointDto, isArray: true })
  points: PointDto[];
}

export class ConsumptionDto {
  @ApiProperty({ example: 812.4 })
  memoryGiHours: number;

  @ApiProperty({ example: 96.1 })
  cpuHours: number;

  @ApiProperty({ example: 120345 })
  requests: number;

  @ApiProperty({ example: 3.2 })
  networkGib: number;
}

export class FailedStageDto {
  @ApiProperty({ example: 'build' })
  stage: string;

  @ApiProperty({ example: 3 })
  count: number;
}

export class DeployStatsDto {
  @ApiProperty({ example: 24 })
  total: number;

  @ApiProperty({ example: 21 })
  succeeded: number;

  @ApiProperty({ nullable: true, example: 48_000, description: 'Successes' })
  averageMs: number | null;

  @ApiProperty({
    type: () => FailedStageDto,
    isArray: true,
    description: 'The most frequent first',
  })
  failedStages: FailedStageDto[];
}

export class ProjectDashboardDto extends LiveDto {
  @ApiProperty()
  generatedAt: Date;

  @ApiProperty({ enum: RANGES })
  range: Range;

  @ApiProperty({
    description: 'false: the live figures are null, the rest is right',
  })
  metricsAvailable: boolean;

  @ApiProperty({
    type: () => AvailabilityDto,
    isArray: true,
    description: 'The project first, then each service. Updated every hour',
  })
  availability: AvailabilityDto[];

  @ApiProperty({
    type: () => IncidentDto,
    isArray: true,
    description: 'Over the range, to the hour, the latest first',
  })
  incidents: IncidentDto[];

  @ApiProperty({
    type: () => ServiceSeriesDto,
    isArray: true,
    description:
      'A point per 15 minutes for 24h, per hour for 7d, per day for 30d',
  })
  series: ServiceSeriesDto[];

  @ApiProperty({
    type: () => ConsumptionDto,
    description: 'Since the 1st of the month (UTC). Updated every hour',
  })
  month: ConsumptionDto;

  @ApiProperty({ type: () => DeployStatsDto, description: 'Over the range' })
  deploys: DeployStatsDto;
}

export class ProjectSummaryDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  name: string;

  @ApiProperty({ enum: Size })
  size: Size;

  @ApiProperty(STATE)
  state: State;

  @ApiProperty({ type: () => ProjectUsageDto })
  usage: ProjectUsageDto;

  @ApiProperty({ nullable: true, example: 0.9995 })
  availability30d: number | null;

  @ApiProperty({ type: () => AlertDto, isArray: true })
  alerts: AlertDto[];

  @ApiProperty({ type: () => DeployingDto, isArray: true })
  deploying: DeployingDto[];

  @ApiProperty({ type: () => RecentDeployDto, nullable: true })
  lastDeploy: RecentDeployDto | null;
}

export class OrganizationDashboardDto {
  @ApiProperty()
  generatedAt: Date;

  @ApiProperty()
  metricsAvailable: boolean;

  @ApiProperty({ type: () => UsedDto, description: 'All the projects' })
  used: UsedDto;

  @ApiProperty({
    type: () => ConsumptionDto,
    description: 'All the projects, since the 1st of the month (UTC)',
  })
  month: ConsumptionDto;

  @ApiProperty({ type: () => ProjectSummaryDto, isArray: true })
  projects: ProjectSummaryDto[];
}
