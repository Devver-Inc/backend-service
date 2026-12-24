import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ProjectsModule } from 'src/projects/projects.module';
import { DeployAgentController } from './deploy-agent.controller';
import { DeployAgentMapper } from './deploy-agent.mapper';
import { DeployAgentRepository } from './deploy-agent.repository';
import { DeployAgentRequests } from './deploy-agent.requests';
import { DeployAgentService } from './deploy-agent.service';
import { EnvReferencesService } from './env-references.service';
import { DeployActivityService } from './deploy-activity.service';
import { DeploymentRunsRepository } from './deployment-runs.repository';
import {
  DeploymentRun,
  DeploymentRunSchema,
} from './schemas/deployment-run.schema';
import { Deployment, DeploymentSchema } from './schemas/deployment.schema';
import { GitAuthorizationService } from './git-authorization.service';
import { GitGatewayController } from './git-gateway.controller';
import { InternalController } from './internal.controller';
import { SshKey, SshKeySchema } from './schemas/ssh-key.schema';
import { SshKeysController } from './ssh-keys.controller';
import { SshKeysRepository } from './ssh-keys.repository';
import { SshKeysService } from './ssh-keys.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Deployment.name, schema: DeploymentSchema },
      { name: DeploymentRun.name, schema: DeploymentRunSchema },
      { name: SshKey.name, schema: SshKeySchema },
    ]),
    forwardRef(() => ProjectsModule),
  ],
  controllers: [
    DeployAgentController,
    SshKeysController,
    GitGatewayController,
    InternalController,
  ],
  providers: [
    DeployAgentService,
    DeployAgentRepository,
    DeployAgentRequests,
    DeploymentRunsRepository,
    DeployActivityService,
    DeployAgentMapper,
    EnvReferencesService,
    GitAuthorizationService,
    SshKeysService,
    SshKeysRepository,
  ],
  exports: [
    DeployAgentService,
    DeployAgentRepository,
    DeploymentRunsRepository,
    DeployActivityService,
    EnvReferencesService,
  ],
})
export class DeployAgentModule {}
