import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { LogtoModule } from 'src/logto/logto.module';
import { UsersModule } from 'src/users/users.module';
import { DeployAgentModule } from 'src/deploy-agent/deploy-agent.module';
import { ArgoCdApiModule } from 'src/argocd/argocd-api.module';
import { ProjectsExceptions } from './_utils/errors/projects-exceptions';
import { ProjectsMapper } from './project.mapper';
import { Project, ProjectSchema } from './project.schema';
import { Comment, CommentSchema } from 'src/comments/comments.schema';
import { UsageHour, UsageHourSchema } from 'src/dashboard/usage-hour.schema';
import { Service, ServiceSchema } from './service.schema';
import { ImagePortsService } from './image-ports.service';
import { ServicesController } from './services.controller';
import { ServicesRepository } from './services.repository';
import { ServicesService } from './services.service';
import { ProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';
import { ProjectValuesYamlGenerator } from './infrastructure/project-values-yaml.generator';
import { RegistriesController } from './registries.controller';
import { RegistriesService } from './registries.service';
import { SecretsController } from './secrets.controller';
import { SecretsService } from './secrets.service';
import { TunnelService } from './tunnel.service';

@Module({
  imports: [
    ArgoCdApiModule,
    MongooseModule.forFeature([
      { name: Project.name, schema: ProjectSchema },
      { name: Comment.name, schema: CommentSchema },
      { name: Service.name, schema: ServiceSchema },
      { name: UsageHour.name, schema: UsageHourSchema },
    ]),
    forwardRef(() => LogtoModule),
    forwardRef(() => UsersModule),
    forwardRef(() => DeployAgentModule),
  ],
  controllers: [
    ProjectsController,
    ServicesController,
    SecretsController,
    RegistriesController,
  ],
  providers: [
    ProjectsService,
    ProjectsRepository,
    ProjectsMapper,
    ProjectsExceptions,
    ProjectValuesYamlGenerator,
    ServicesService,
    ImagePortsService,
    ServicesRepository,
    SecretsService,
    RegistriesService,
    TunnelService,
  ],
  exports: [
    ProjectsService,
    ProjectsMapper,
    ServicesService,
    ServicesRepository,
  ],
})
export class ProjectsModule {}
