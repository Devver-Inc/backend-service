import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LeanWithMongoId } from 'src/_utils/types';
import { DeploymentRun } from './schemas/deployment-run.schema';

export type DeploymentRunLean = LeanWithMongoId<DeploymentRun>;

export type SucceededRun = Pick<
  DeploymentRun,
  'deploymentId' | 'commit' | 'startedAt' | 'durationMs'
>;

export interface RunStats {
  total: number;
  succeeded: number;
  averageMs: number | null;
  failedStages: { stage: string; count: number }[];
}

@Injectable()
export class DeploymentRunsRepository {
  constructor(
    @InjectModel(DeploymentRun.name) private model: Model<DeploymentRun>,
  ) {}

  create = (run: DeploymentRun): Promise<void> =>
    this.model.create(run).then(() => {});

  recent = (projectId: string, limit: number): Promise<DeploymentRunLean[]> =>
    this.model
      .find({ projectId })
      .sort({ startedAt: -1 })
      .limit(limit)
      .lean()
      .exec();

  succeededOf = (
    projectId: string,
    deploymentIds: string[],
  ): Promise<SucceededRun[]> =>
    this.model
      .find({
        projectId,
        deploymentId: { $in: deploymentIds },
        succeeded: true,
      })
      .select('deploymentId commit startedAt durationMs')
      .sort({ startedAt: -1 })
      .lean()
      .exec();

  latestOf = async (
    projectIds: string[],
  ): Promise<Map<string, DeploymentRunLean>> => {
    const rows = await this.model
      .aggregate<{
        _id: string;
        run: DeploymentRunLean;
      }>([
        { $match: { projectId: { $in: projectIds } } },
        { $sort: { projectId: 1, startedAt: -1 } },
        { $group: { _id: '$projectId', run: { $first: '$$ROOT' } } },
      ])
      .exec();
    return new Map(rows.map(({ _id, run }) => [_id, run]));
  };

  stats = async (projectId: string, since: Date): Promise<RunStats> => {
    const rows = await this.model
      .aggregate<{
        _id: { succeeded: boolean; stage: string | null };
        count: number;
        durationMs: number;
      }>([
        { $match: { projectId, startedAt: { $gte: since } } },
        {
          $group: {
            _id: { succeeded: '$succeeded', stage: '$stage' },
            count: { $sum: 1 },
            durationMs: { $sum: '$durationMs' },
          },
        },
      ])
      .exec();
    const good = rows.filter((row) => row._id.succeeded);
    const succeeded = good.reduce((sum, row) => sum + row.count, 0);
    return {
      total: rows.reduce((sum, row) => sum + row.count, 0),
      succeeded,
      averageMs: succeeded
        ? Math.round(
            good.reduce((sum, row) => sum + row.durationMs, 0) / succeeded,
          )
        : null,
      failedStages: rows
        .filter((row) => !row._id.succeeded)
        .map((row) => ({ stage: row._id.stage ?? 'unknown', count: row.count }))
        .sort((a, b) => b.count - a.count),
    };
  };

  deleteByProject = (projectId: string): Promise<void> =>
    this.model
      .deleteMany({ projectId })
      .exec()
      .then(() => {});
}
