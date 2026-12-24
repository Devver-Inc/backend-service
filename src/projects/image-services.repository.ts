import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { LeanWithMongoId } from 'src/_utils/types';
import { ImageService } from './image-service.schema';
import { ImageServiceSpec, ManifestStatus } from './project.types';

export type ImageServiceLean = LeanWithMongoId<ImageService>;

@Injectable()
export class ImageServicesRepository {
  constructor(
    @InjectModel(ImageService.name) private model: Model<ImageService>,
  ) {}

  findByProject = (projectId: string): Promise<ImageServiceLean[]> =>
    this.model.find({ projectId }).sort({ name: 1 }).lean().exec();

  put = (
    projectId: string,
    spec: ImageServiceSpec,
    manifestStatus: ManifestStatus,
  ): Promise<ImageServiceLean> =>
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
