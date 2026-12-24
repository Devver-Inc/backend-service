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
  PutSecretDto,
  SecretParamsDto,
} from './_utils/dto/requests/put-secret.dto';
import { ProjectsService } from './projects.service';
import { SecretsService } from './secrets.service';

@ApiTags('Secrets')
@ApiResponse({
  status: HttpStatus.FORBIDDEN,
  description: 'PROJECT_ACCESS_DENIED or PUSH_NOT_ALLOWED',
})
@Protect({ roles: [UserRoleEnum.ADMIN, UserRoleEnum.DEVELOPER] })
@Controller('projects/:projectId/secrets')
export class SecretsController {
  constructor(
    private readonly projectsService: ProjectsService,
    private readonly secretsService: SecretsService,
  ) {}

  @Get()
  @ApiOperation({ summary: "Names of the project's secrets, never the values" })
  @ApiResponse({ status: HttpStatus.OK, type: [String] })
  async list(
    @Param() { projectId }: ProjectParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<string[]> {
    return this.secretsService.list(
      await this.projectsService.assertCanPush(projectId, user),
    );
  }

  @Put(':name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({
    summary: 'Create a secret or replace its value',
    description:
      'Used in the env of a deploy or of a service as `${secret.NAME}`. What already runs keeps the old value until its next deploy or PUT.',
  })
  async put(
    @Param() { projectId, name }: SecretParamsDto,
    @Body() { value }: PutSecretDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<void> {
    await this.projectsService.assertCanPush(projectId, user);
    await this.secretsService.put(projectId, name, value);
  }

  @Delete(':name')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Delete a secret' })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'SECRET_NOT_FOUND',
  })
  async remove(
    @Param() { projectId, name }: SecretParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<void> {
    await this.secretsService.remove(
      await this.projectsService.assertCanPush(projectId, user),
      name,
    );
  }
}
