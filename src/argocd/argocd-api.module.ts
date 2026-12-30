import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { HttpModule } from '@nestjs/axios';
import { ArgoCdRequests } from './argocd.requests';
import { ArgoSyncJob, ArgoSyncJobSchema } from './argocd-sync-job.schema';
import { ArgoCdSyncJobsRepository } from './argocd-sync-jobs.repository';
import { ArgoCdSyncService } from './argocd-sync.service';

/** Argo API calls only, so ProjectsModule can use them without importing ArgocdModule. */
@Module({
  imports: [
    HttpModule.register({ timeout: 15_000 }),
    MongooseModule.forFeature([
      { name: ArgoSyncJob.name, schema: ArgoSyncJobSchema },
    ]),
  ],
  providers: [ArgoCdRequests, ArgoCdSyncService, ArgoCdSyncJobsRepository],
  exports: [ArgoCdRequests, ArgoCdSyncService],
})
export class ArgoCdApiModule {}
