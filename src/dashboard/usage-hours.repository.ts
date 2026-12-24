import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { UsageHour } from './usage-hour.schema';

export interface UsageTotals {
  upMinutes: number;
  expectedMinutes: number;
  memoryGiHours: number;
  cpuHours: number;
  requests: number;
  errorCount: number;
  networkGib: number;
}

const SUMS = Object.fromEntries(
  (
    [
      'upMinutes',
      'expectedMinutes',
      'memoryGiHours',
      'cpuHours',
      'requests',
      'errorCount',
      'networkGib',
    ] satisfies (keyof UsageTotals)[]
  ).map((field) => [field, { $sum: `$${field}` }]),
);

@Injectable()
export class UsageHoursRepository {
  constructor(@InjectModel(UsageHour.name) private model: Model<UsageHour>) {}

  save = async (hours: UsageHour[]): Promise<void> => {
    if (!hours.length) return;
    await this.model.bulkWrite(
      hours.map((usage) => ({
        updateOne: {
          filter: {
            projectId: usage.projectId,
            service: usage.service,
            hour: usage.hour,
          },
          update: { $set: usage },
          upsert: true,
        },
      })),
    );
  };

  latestHour = (): Promise<Date | undefined> =>
    this.model
      .findOne({}, { hour: 1 })
      .sort({ hour: -1 })
      .lean()
      .exec()
      .then((doc) => doc?.hour);

  ofHour = (hour: Date): Promise<UsageHour[]> =>
    this.model.find({ hour }).lean().exec();

  /** One total per project. */
  byProject = (
    projectIds: string[],
    since: Date,
  ): Promise<Map<string, UsageTotals>> =>
    this.sum({ projectId: { $in: projectIds } }, since, '$projectId');

  /** One total per service. */
  byService = (
    projectId: string,
    since: Date,
  ): Promise<Map<string, UsageTotals>> =>
    this.sum({ projectId }, since, '$service');

  series = (
    projectId: string,
    since: Date,
    unit: 'hour' | 'day',
  ): Promise<
    (UsageTotals & { _id: { service: string; at: Date }; hours: number })[]
  > =>
    this.model
      .aggregate([
        { $match: { projectId, hour: { $gte: since } } },
        {
          $group: {
            _id: {
              service: '$service',
              at: { $dateTrunc: { date: '$hour', unit } },
            },
            hours: { $sum: 1 },
            ...SUMS,
          },
        },
        { $sort: { '_id.at': 1 } },
      ])
      .exec();

  /** The hours where a service was down for a while, the latest first. */
  downHours = (
    projectId: string,
    since: Date,
    limit: number,
  ): Promise<UsageHour[]> =>
    this.model
      .find({
        projectId,
        hour: { $gte: since },
        $expr: { $lt: ['$upMinutes', '$expectedMinutes'] },
      })
      .sort({ hour: -1 })
      .limit(limit)
      .lean()
      .exec();

  private sum = async (
    filter: object,
    since: Date,
    by: string,
  ): Promise<Map<string, UsageTotals>> => {
    const rows = await this.model
      .aggregate<
        UsageTotals & { _id: string }
      >([{ $match: { ...filter, hour: { $gte: since } } }, { $group: { _id: by, ...SUMS } }])
      .exec();
    return new Map(rows.map((row) => [row._id, row]));
  };
}
