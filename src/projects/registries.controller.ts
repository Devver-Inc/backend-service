import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Put,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Protect } from 'src/_utils/decorators/protect.decorator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { ConnectedUserWithOrgs } from 'src/logto/_utils/decorator/connected-user.decorator';
import { UserRoleEnum } from 'src/logto/_utils/enums/permissions.enum';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import {
  PutRegistryDto,
  RegistryParamsDto,
} from './_utils/dto/requests/put-registry.dto';
import { GetRegistryDto } from './_utils/dto/responses/get-registry.dto';
import { ProjectsService } from './projects.service';
import { RegistriesService } from './registries.service';

@ApiTags('Registries')
@ApiResponse({
  status: HttpStatus.FORBIDDEN,
  description: 'PROJECT_ACCESS_DENIED or PUSH_NOT_ALLOWED',
})
@Protect({ roles: [UserRoleEnum.ADMIN, UserRoleEnum.DEVELOPER] })
@Controller('projects/:projectId/registries')
export class RegistriesController {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly registriesService: RegistriesService,
  ) {}

  @Get()
  @ApiOperation({
    summary: 'The registries the project is logged in to, never the passwords',
  })
  @ApiResponse({ status: HttpStatus.OK, type: GetRegistryDto, isArray: true })
  async list(
    @Param() { projectId }: ProjectParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<GetRegistryDto[]> {
    return this.registriesService.list(
      await this.projectsService.assertCanPush(projectId, user),
    );
  }

  @Put(':host')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Log the project in to a registry, or replace its login',
    description:
      'Every image service of the project whose image is on this registry pulls it with this login. The first login for a registry restarts the services that already use it. A wrong login is not refused here: the logs of the service say why its image cannot be pulled.',
  })
  async put(
    @Param() { projectId, host }: RegistryParamsDto,
    @Body() dto: PutRegistryDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<void> {
    await this.registriesService.put(
      await this.projectsService.assertCanPush(projectId, user),
      host,
      dto,
    );
  }

  @Delete(':host')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete the login of a registry' })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'REGISTRY_NOT_FOUND',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'REGISTRY_IN_USE: services still use an image of it',
  })
  async remove(
    @Param() { projectId, host }: RegistryParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<void> {
    await this.registriesService.remove(
      await this.projectsService.assertCanPush(projectId, user),
      host,
    );
  }
}
