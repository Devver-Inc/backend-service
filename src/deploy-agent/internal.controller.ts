import { Controller, Get, Param, UseGuards } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { Public } from 'src/logto/_utils/decorator/public.decorator';
import { ServiceParamsDto } from 'src/projects/_utils/dto/requests/put-service.dto';
import { AgentTokenGuard } from './_utils/guards/agent-token.guard';
import { ReconcileItem } from './_utils/types/agent.types';
import { DeployAgentService } from './deploy-agent.service';

@ApiExcludeController()
@Public()
@UseGuards(AgentTokenGuard)
@Controller('internal/projects/:projectId')
export class InternalController {
  constructor(private readonly deployAgentService: DeployAgentService) {}

  @Get('services/:name/deployments')
  listDesiredDeployments(
    @Param() { projectId, name }: ServiceParamsDto,
  ): Promise<ReconcileItem[]> {
    return this.deployAgentService.listDesiredDeployments(projectId, name);
  }
}
