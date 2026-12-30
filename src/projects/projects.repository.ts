import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter, Types } from 'mongoose';
import { Comment } from 'src/comments/comments.schema';
import { escapeRegex } from 'src/_utils/functions/escape-regex.function';
import { toMongoPage } from 'src/_utils/pagination/pagination.mapper';
import { ProjectsPaginatedQueryDto } from './_utils/dto/query/projects-paginated-query.dto';
import { ProjectDomain } from './project.domain';
import { Project, ProjectDocument } from './project.schema';
import { ManifestStatus, RegistryLogin } from './project.types';
import { LeanWithMongoId } from 'src/_utils/types';
import { UsageHour } from 'src/dashboard/usage-hour.schema';

export type ProjectLean = LeanWithMongoId<Project>;

@Injectable()
export class ProjectsRepository {
  NOT_FOUND_ERROR = 'PROJECT_NOT_FOUND';

  constructor(
    @InjectModel(Project.name) private projectModel: Model<Project>,
    @InjectModel(Comment.name) private commentModel: Model<Comment>,
    @InjectModel(UsageHour.name) private usageModel: Model<UsageHour>,
  ) {}

  findIdsByOrganization = (organizationId: string): Promise<string[]> =>
    this.projectModel
      .find({ organizationId }, { _id: 1 })
      .lean()
      .exec()
      .then((docs) => docs.map((doc) => doc._id.toString()));

  countByOrganization = (organizationId: string): Promise<number> =>
    this.projectModel.countDocuments({ organizationId }).exec();

  deleteComments = (projectId: string): Promise<void> =>
    this.commentModel
      .deleteMany({ projectId: new Types.ObjectId(projectId) })
      .exec()
      .then(() => {});

  deleteUsage = (projectId: string): Promise<void> =>
    this.usageModel
      .deleteMany({ projectId })
      .exec()
      .then(() => {});

  /** All of them, or only those `memberId` is on the team of. */
  findAllOfOrganization = (
    organizationId: string,
    memberId?: string,
  ): Promise<ProjectLean[]> =>
    this.projectModel
      .find({ organizationId, ...(memberId && { teamMemberIds: memberId }) })
      .sort({ name: 1 })
      .lean()
      .exec();

  create = async (domain: ProjectDomain): Promise<ProjectDocument> => {
    try {
      return await this.projectModel.create(domain);
    } catch (err: unknown) {
      if (
        typeof err === 'object' &&
        err !== null &&
        'code' in err &&
        (err as { code: unknown }).code === 11000
      ) {
        throw new BadRequestException('PROJECT_NAME_ALREADY_EXISTS');
      }
      throw err;
    }
  };

  findById = (id: string): Promise<ProjectDocument> =>
    this.projectModel
      .findById(id)
      .orFail(new NotFoundException(this.NOT_FOUND_ERROR))
      .exec();

  findByProjectAndOrganizationId = (
    projectId: string,
    organizationId: string,
  ): Promise<ProjectDocument> =>
    this.projectModel
      .findOne({ _id: projectId, organizationId })
      .orFail(new NotFoundException(this.NOT_FOUND_ERROR))
      .exec();

  findByOrganizationId = async (
    organizationId: string,
    query: ProjectsPaginatedQueryDto,
  ): Promise<{ projects: ProjectLean[]; totalCount: number }> => {
    const filter: QueryFilter<Project> = { organizationId };

    if (query.search) {
      filter.name = { $regex: escapeRegex(query.search), $options: 'i' };
    }

    const { sort, skip, limit } = toMongoPage(query);

    const [projects, totalCount] = await Promise.all([
      this.projectModel
        .find(filter)
        .sort(sort)
        .skip(skip)
        .limit(limit || 10)
        .lean()
        .exec(),
      this.projectModel.countDocuments(filter).exec(),
    ]);

    return { projects, totalCount };
  };

  findByOrganizationAndMember = async (
    organizationId: string,
    userId: string,
    query: ProjectsPaginatedQueryDto,
  ): Promise<{ projects: ProjectLean[]; totalCount: number }> => {
    const filter: QueryFilter<Project> = {
      organizationId,
      teamMemberIds: userId,
    };

    if (query.search) {
      filter.name = { $regex: escapeRegex(query.search), $options: 'i' };
    }

    const { sort, skip, limit } = toMongoPage(query);

    const [projects, totalCount] = await Promise.all([
      this.projectModel
        .find(filter)
        .sort(sort)
        .skip(skip)
        .limit(limit || 10)
        .lean()
        .exec(),
      this.projectModel.countDocuments(filter).exec(),
    ]);

    return { projects, totalCount };
  };

  save = (project: ProjectDocument): Promise<ProjectDocument> => project.save();

  deleteById = async (id: string): Promise<void> => {
    await this.projectModel
      .findByIdAndDelete(id)
      .orFail(new NotFoundException(this.NOT_FOUND_ERROR))
      .exec();
  };

  addSecretName = (projectId: string, name: string): Promise<void> =>
    this.projectModel
      .updateOne({ _id: projectId }, { $addToSet: { secretNames: name } })
      .exec()
      .then(() => {});

  removeSecretName = (projectId: string, name: string): Promise<void> =>
    this.projectModel
      .updateOne({ _id: projectId }, { $pull: { secretNames: name } })
      .exec()
      .then(() => {});

  setRegistries = (
    projectId: string,
    registries: RegistryLogin[],
  ): Promise<ProjectDocument> =>
    this.projectModel
      .findByIdAndUpdate(
        projectId,
        { $set: { registries } },
        { returnDocument: 'after' },
      )
      .orFail(new NotFoundException(this.NOT_FOUND_ERROR))
      .exec();

  updateDeploymentManifestStatus = (
    projectId: string,
    status: ManifestStatus,
  ): Promise<ProjectDocument> =>
    this.projectModel
      .findByIdAndUpdate(
        projectId,
        { $set: { 'deploymentConfig.manifestStatus': status } },
        { returnDocument: 'after' },
      )
      .orFail(new NotFoundException(this.NOT_FOUND_ERROR))
      .exec();
}
