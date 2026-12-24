import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { MemoryStoredFile, NestjsFormDataModule } from 'nestjs-form-data';
import { EnvironmentVariables, validateEnv } from './_utils/config/env.config';
import { GitHubModule } from './_shared/github/github.module';
import { CommentsModule } from './comments/comments.module';
import { StorageModule } from './storage/storage.module';
import { ProjectsModule } from './projects/projects.module';
import { UsersModule } from './users/users.module';
import { WebhooksModule } from './webhooks/webhooks.module';
import { DeployAgentModule } from './deploy-agent/deploy-agent.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ArgocdModule } from './argocd/argocd.module';
import { VaultModule } from './_shared/vault/vault.module';

@Module({
  imports: [
    MongooseModule.forRootAsync({
      imports: [ConfigModule],
      inject: [ConfigService],
      useFactory: (
        configService: ConfigService<EnvironmentVariables, true>,
      ) => ({
        uri: configService.get('DATABASE').DATABASE_URL,
        dbName: configService.get('DATABASE').DATABASE_NAME,
      }),
    }),
    ConfigModule.forRoot({ validate: validateEnv, isGlobal: true }),
    NestjsFormDataModule.config({ isGlobal: true, storage: MemoryStoredFile }),
    GitHubModule,
    UsersModule,
    WebhooksModule,
    StorageModule,
    ProjectsModule,
    CommentsModule,
    DeployAgentModule,
    ArgocdModule,
    DashboardModule,
    VaultModule,
  ],
})
export class AppModule {}
