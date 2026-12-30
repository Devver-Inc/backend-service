import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  HttpStatus,
  Param,
  Put,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Protect } from 'src/_utils/decorators/protect.decorator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { ConnectedUserWithOrgs } from 'src/logto/_utils/decorator/connected-user.decorator';
import { UserRoleEnum } from 'src/logto/_utils/enums/permissions.enum';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import {
  ImagePortsQueryDto,
  ServiceParamsDto,
  PutServiceDto,
} from './_utils/dto/requests/put-service.dto';
import {
  GetImagePortsDto,
  GetServiceDto,
  ProjectServicesDto,
} from './_utils/dto/responses/get-service.dto';
import { ImagePortsService } from './image-ports.service';
import { RegistriesService } from './registries.service';
import { ServicesService } from './services.service';
import { ProjectsService } from './projects.service';

@ApiTags('Services')
@ApiResponse({
  status: HttpStatus.FORBIDDEN,
  description: 'PROJECT_ACCESS_DENIED or PUSH_NOT_ALLOWED',
})
@Controller('projects/:projectId/services')
export class ServicesController {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly servicesService: ServicesService,
    private readonly imagePortsService: ImagePortsService,
    private readonly registriesService: RegistriesService,
  ) {}

  @Protect()
  @Get()
  @ApiOperation({
    summary: "The project's services, its quota and what they use of it",
  })
  @ApiResponse({ status: HttpStatus.OK, type: ProjectServicesDto })
  async list(
    @Param() { projectId }: ProjectParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<ProjectServicesDto> {
    return this.servicesService.list(
      await this.projectsService.assertProjectAccess(projectId, user),
    );
  }

  @Protect({ roles: [UserRoleEnum.ADMIN, UserRoleEnum.DEVELOPER] })
  @Get('image-ports')
  @ApiOperation({
    summary: 'The ports an image declares, to prefill `ports`',
    description:
      "Docker Hub, ghcr.io, quay.io, registry.gitlab.com and mcr.microsoft.com. A private image is read with the project's login. Empty when the image declares none: the user gives them.",
  })
  @ApiResponse({ status: HttpStatus.OK, type: GetImagePortsDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'INVALID_IMAGE or REGISTRY_NOT_SUPPORTED',
  })
  @ApiResponse({ status: HttpStatus.NOT_FOUND, description: 'IMAGE_NOT_FOUND' })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'REGISTRY_UNAVAILABLE',
  })
  async imagePorts(
    @Param() { projectId }: ProjectParamsDto,
    @Query() { image }: ImagePortsQueryDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<GetImagePortsDto> {
    const project = await this.projectsService.assertCanPush(projectId, user);
    return {
      ports: await this.imagePortsService.read(
        image,
        await this.registriesService.authFor(project, image),
      ),
    };
  }

  @Protect({ roles: [UserRoleEnum.ADMIN, UserRoleEnum.DEVELOPER] })
  @Put(':name')
  @ApiOperation({
    summary:
      "Run a Docker image or the project's code as a service, or replace its definition",
    description:
      'Without `image` it is a code service: only `size` (default `m`) is allowed, it is also created by its first deploy, and changing its size restarts it. With an image, the name is also its address inside the project (`db:5432`). Env values are write-only: they go to Vault and only their names are returned; without `env`, the current one is kept. `manifestStatus: failed` means the same call must be sent again. A WebSocket on `.../services/:name/tunnel?port=<port name>` reaches a port from a developer machine.',
  })
  @ApiResponse({ status: HttpStatus.OK, type: GetServiceDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description:
      'LINK_NOT_FOUND, INVALID_ENV, SECRET_NOT_FOUND, SERVICE_URL_NOT_FOUND, IMAGE_REQUIRED or a validation error',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description:
      'QUOTA_EXCEEDED ({ usage, quota }), VOLUME_IMMUTABLE, SERVICE_KIND_IMMUTABLE or PUBLIC_URL_TAKEN',
  })
  async put(
    @Param() { projectId, name }: ServiceParamsDto,
    @Body() dto: PutServiceDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<GetServiceDto> {
    return this.servicesService.put(
      await this.projectsService.assertProjectAccess(projectId, user),
      name,
      dto,
      user,
    );
  }

  @Protect({ roles: [UserRoleEnum.ADMIN, UserRoleEnum.DEVELOPER] })
  @Get(':name/logs')
  @Header('Content-Type', 'text/plain; charset=utf-8')
  @ApiOperation({
    summary: 'Last 200 log lines of an image service',
    description:
      'Of its last run when it keeps crashing. When it never started, the reason (image not found).',
  })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'SERVICE_IS_CODE: use the logs of its deployments',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'SERVICE_NOT_FOUND',
  })
  @ApiResponse({
    status: HttpStatus.SERVICE_UNAVAILABLE,
    description: 'LOGS_UNAVAILABLE: the service has no pod yet',
  })
  async logs(
    @Param() { projectId, name }: ServiceParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<string> {
    return this.servicesService.logs(
      await this.projectsService.assertProjectAccess(projectId, user),
      name,
      user,
    );
  }

  @Protect({ roles: [UserRoleEnum.ADMIN] })
  @Delete(':name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Delete a service, its data, its env and its deployments',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'SERVICE_NOT_FOUND',
  })
  @ApiResponse({
    status: HttpStatus.CONFLICT,
    description: 'SERVICE_IN_USE: other services still link it',
  })
  async remove(
    @Param() { projectId, name }: ServiceParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<void> {
    return this.servicesService.remove(
      await this.projectsService.assertProjectAccess(projectId, user),
      name,
    );
  }
}
