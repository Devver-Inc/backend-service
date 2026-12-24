import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { DeployAgentModule } from 'src/deploy-agent/deploy-agent.module';
import { ProjectsModule } from 'src/projects/projects.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';
import { LiveMetricsService } from './live-metrics.service';
import { PrometheusRequests } from './prometheus.requests';
import { UsageHour, UsageHourSchema } from './usage-hour.schema';
import { UsageHoursRepository } from './usage-hours.repository';
import { UsageRollupService } from './usage-rollup.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: UsageHour.name, schema: UsageHourSchema },
    ]),
    DeployAgentModule,
    ProjectsModule,
  ],
  controllers: [DashboardController],
  providers: [
    DashboardService,
    LiveMetricsService,
    PrometheusRequests,
    UsageHoursRepository,
    UsageRollupService,
  ],
})
export class DashboardModule {}
