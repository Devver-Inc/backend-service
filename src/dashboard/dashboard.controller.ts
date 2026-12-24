import {
  Controller,
  Get,
  Header,
  HttpStatus,
  MessageEvent,
  Param,
  Query,
  Sse,
} from '@nestjs/common';
import {
  ApiExtraModels,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Observable } from 'rxjs';
import { Protect } from 'src/_utils/decorators/protect.decorator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { ConnectedUserWithOrgs } from 'src/logto/_utils/decorator/connected-user.decorator';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import {
  DashboardQueryDto,
  LiveUpdateDto,
  OrganizationDashboardDto,
  ProjectDashboardDto,
} from './_utils/dto/dashboard.dto';
import { DashboardService } from './dashboard.service';

@ApiTags('Dashboard')
@Controller()
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Protect()
  @Get('dashboard')
  @ApiOperation({
    summary: 'The current organization: every project the user may open',
  })
  @ApiResponse({ status: HttpStatus.OK, type: OrganizationDashboardDto })
  getOrganization(
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<OrganizationDashboardDto> {
    return this.dashboard.organization(user);
  }

  @Protect()
  @Get('projects/:projectId/dashboard')
  @ApiOperation({ summary: 'Everything the page of a project shows' })
  @ApiResponse({ status: HttpStatus.OK, type: ProjectDashboardDto })
  @ApiResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'PROJECT_ACCESS_DENIED',
  })
  getProject(
    @Param() { projectId }: ProjectParamsDto,
    @Query() { range }: DashboardQueryDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<ProjectDashboardDto> {
    return this.dashboard.project(projectId, range ?? '24h', user);
  }

  @Protect()
  @Sse('projects/:projectId/dashboard/stream')
  @Header('Cache-Control', 'no-cache')
  @Header('X-Accel-Buffering', 'no')
  @ApiExtraModels(LiveUpdateDto)
  @ApiOperation({
    summary: 'SSE: the live part of a project page',
    description:
      'The first event has every live field, the next ones only the fields that changed, each complete: merge them over the page, `{ ...page, ...event }`. Deploys arrive at once, figures about every 30 seconds.',
  })
  @ApiResponse({
    status: HttpStatus.OK,
    schema: { properties: { data: { $ref: getSchemaPath(LiveUpdateDto) } } },
  })
  watchProject(
    @Param() { projectId }: ProjectParamsDto,
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
  ): Promise<Observable<MessageEvent>> {
    return this.dashboard.watch(projectId, user);
  }
}
