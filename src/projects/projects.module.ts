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
import { ImageService, ImageServiceSchema } from './image-service.schema';
import { ImageServicesController } from './image-services.controller';
import { ImageServicesRepository } from './image-services.repository';
import { ImageServicesService } from './image-services.service';
import { ProjectsController } from './projects.controller';
import { ProjectsRepository } from './projects.repository';
import { ProjectsService } from './projects.service';
import { ProjectValuesYamlGenerator } from './infrastructure/project-values-yaml.generator';
import { SecretsController } from './secrets.controller';
import { SecretsService } from './secrets.service';
import { TunnelService } from './tunnel.service';

@Module({
  imports: [
    ArgoCdApiModule,
    MongooseModule.forFeature([
      { name: Project.name, schema: ProjectSchema },
      { name: Comment.name, schema: CommentSchema },
      { name: ImageService.name, schema: ImageServiceSchema },
    ]),
    forwardRef(() => LogtoModule),
    forwardRef(() => UsersModule),
    forwardRef(() => DeployAgentModule),
  ],
  controllers: [ProjectsController, ImageServicesController, SecretsController],
  providers: [
    ProjectsService,
    ProjectsRepository,
    ProjectsMapper,
    ProjectsExceptions,
    ProjectValuesYamlGenerator,
    ImageServicesService,
    ImageServicesRepository,
    SecretsService,
    TunnelService,
  ],
  exports: [
    ProjectsService,
    ProjectsMapper,
    ImageServicesService,
    ImageServicesRepository,
  ],
})
export class ProjectsModule {}
