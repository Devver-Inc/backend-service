import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LeanWithMongoId } from 'src/_utils/types';
import { Service } from './service.schema';
import { ServiceSpec, ManifestStatus } from './project.types';

export type ServiceLean = LeanWithMongoId<Service>;

@Injectable()
export class ServicesRepository {
  constructor(@InjectModel(Service.name) private model: Model<Service>) {}

  findByProject = (projectId: string): Promise<ServiceLean[]> =>
    this.model.find({ projectId }).sort({ name: 1 }).lean().exec();

  findByProjects = (projectIds: string[]): Promise<ServiceLean[]> =>
    this.model
      .find({ projectId: { $in: projectIds } })
      .sort({ name: 1 })
      .lean()
      .exec();

  findAll = (): Promise<ServiceLean[]> => this.model.find().lean().exec();

  put = (
    projectId: string,
    spec: ServiceSpec,
    manifestStatus: ManifestStatus,
  ): Promise<ServiceLean> =>
    this.model
      .findOneAndUpdate(
        { projectId, name: spec.name },
        { $set: { ...spec, manifestStatus } },
        { upsert: true, returnDocument: 'after' },
      )
      .lean()
      .orFail()
      .exec();

  delete = (projectId: string, name: string): Promise<void> =>
    this.model
      .deleteOne({ projectId, name })
      .exec()
      .then(() => {});
}
