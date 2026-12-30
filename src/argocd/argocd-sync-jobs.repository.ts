import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { ArgoSyncJob } from './argocd-sync-job.schema';

// Longer than a run: every call to Argo has a timeout.
const LOCK_MS = 5 * 60_000;
const UNLOCKED = new Date(0);

export interface SyncRequest {
  projectId: string;
  service: string | null;
  reload?: boolean;
  registry?: boolean;
}

@Injectable()
export class ArgoCdSyncJobsRepository {
  constructor(
    @InjectModel(ArgoSyncJob.name) private model: Model<ArgoSyncJob>,
  ) {}

  request = async (
    app: string,
    { projectId, service, reload, registry }: SyncRequest,
    runAt: Date,
  ): Promise<void> => {
    await this.model
      .updateOne(
        { _id: app },
        {
          $set: {
            projectId,
            service,
            runAt,
            version: randomUUID(),
            attempts: 0,
            failed: false,
            ...(reload && { reload }),
            ...(registry && { registry }),
          },
        },
        { upsert: true },
      )
      .exec();
  };

  claim = (now = new Date()): Promise<ArgoSyncJob | null> =>
    this.model
      .findOneAndUpdate(
        { failed: false, runAt: { $lte: now }, lockedUntil: { $lte: now } },
        {
          $set: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
          $inc: { attempts: 1 },
        },
        { sort: { runAt: 1 }, returnDocument: 'after' },
      )
      .lean()
      .exec();

  finish = async ({ _id, version }: ArgoSyncJob): Promise<void> => {
    const { deletedCount } = await this.model.deleteOne({ _id, version });
    if (!deletedCount) await this.unlock(_id);
  };

  postpone = async (
    { _id, version }: ArgoSyncJob,
    change: { runAt: Date } | { failed: true },
  ): Promise<void> => {
    await this.model.updateOne({ _id, version }, { $set: change });
    await this.unlock(_id);
  };

  delete = async (
    filter: { _id: string } | { projectId: string },
  ): Promise<void> => {
    await this.model.deleteMany(filter);
  };

  private unlock = async (_id: string): Promise<void> => {
    await this.model.updateOne({ _id }, { $set: { lockedUntil: UNLOCKED } });
  };
}
