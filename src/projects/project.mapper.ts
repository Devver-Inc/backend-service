import { Injectable } from '@nestjs/common';
import { DocOrLean } from 'src/_utils/types';
import { LogtoUser } from 'src/logto/_utils/types/responses/responses.type';
import { UsersMapper } from 'src/users/user.mapper';
import { GetProjectDto } from './_utils/dto/responses/get-project.dto';
import { GetProjectLightDto } from './_utils/dto/responses/get-project-light.dto';
import { Project, ProjectDocument } from './project.schema';

@Injectable()
export class ProjectsMapper {
  constructor(private readonly usersMapper: UsersMapper) {}

  toProjectLightDto = (project: DocOrLean<Project>): GetProjectLightDto => ({
    id: project._id.toString(),
    name: project.name,
    description: project.description ?? null,
    createdAt: project.createdAt,
  });

  toProjectDto = (
    project: ProjectDocument,
    createdByUser: LogtoUser | null,
    teamMembers: LogtoUser[],
  ): GetProjectDto => ({
    id: project._id.toString(),
    name: project.name,
    description: project.description ?? null,
    organizationId: project.organizationId,
    createdBy: createdByUser
      ? this.usersMapper.toUserLightDto(createdByUser)
      : null,
    size: project.size,
    teamMembers: this.usersMapper.toUserLightDtoFromArray(teamMembers),
    overlayEnabled: project.overlayEnabled,
    overlayAccessControl: {
      commentPermission: project.overlayAccessControl?.commentPermission,
    },
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
  });
}
