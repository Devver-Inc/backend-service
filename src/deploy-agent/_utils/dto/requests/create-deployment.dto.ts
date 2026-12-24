import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsDefined,
  IsOptional,
  IsString,
  Matches,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { SERVICE_NAME_PATTERN } from 'src/projects/_utils/constants/service-patterns';
import {
  BRANCH_PATTERN,
  COMMIT_PATTERN,
  ROOT_COMMIT_PATTERN,
} from '../../constants/validation-patterns';
import { ServiceConfig } from '../../types/agent.types';
import { IsStringRecord } from '../../validators/is-string-record.validator';

export class DeployServiceDto implements ServiceConfig {
  @ApiProperty({
    example: 'web',
    description: 'Any name; its first deploy creates the service',
  })
  @Matches(SERVICE_NAME_PATTERN, { message: 'INVALID_SERVICE_NAME' })
  name: string;

  @ApiPropertyOptional({ example: './apps/api' })
  @IsOptional()
  @IsString()
  root?: string;

  @ApiPropertyOptional({ example: 'npm install' })
  @IsOptional()
  @IsString()
  install?: string;

  @ApiPropertyOptional({ example: 'npm run build' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  build?: string;

  @ApiPropertyOptional({ example: 'npm run start:prod' })
  @IsOptional()
  @IsString()
  @MinLength(1)
  start?: string;

  @ApiPropertyOptional({
    description:
      'A process without an HTTP server (queue consumer, cron): it gets no URL, and is ready once it has run for 5 seconds',
  })
  @IsOptional()
  @IsBoolean()
  worker?: boolean;
}

export class CreateAgentDeploymentDto {
  @ApiProperty({ example: '9fceb02d0ae598e95dc970b74767f19372d61af8' })
  @IsString()
  @Matches(ROOT_COMMIT_PATTERN, { message: 'INVALID_ROOT_COMMIT' })
  rootCommit: string;

  @ApiProperty({
    description: 'Full commit to deploy; it must have been pushed',
    example: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
  })
  @IsString()
  @Matches(COMMIT_PATTERN, { message: 'INVALID_COMMIT' })
  commit: string;

  @ApiPropertyOptional({
    description:
      'Replace the nearest deployed ancestor of the same service and branch instead of creating a new deployment; with none, it is a new one',
  })
  @IsOptional()
  @IsBoolean()
  amend?: boolean;

  @ApiPropertyOptional({
    description:
      "Git branch deployed from (the CLI sends the current one). The branch's latest deployment of the service is served at a stable URL, `<branch>--<service>--<projectId>.preview.<domain>`",
    example: 'feat/login',
  })
  @IsOptional()
  @IsString()
  @Matches(BRANCH_PATTERN, { message: 'INVALID_BRANCH' })
  branch?: string;

  @ApiProperty({ type: () => DeployServiceDto })
  @IsDefined()
  @ValidateNested()
  @Type(() => DeployServiceDto)
  service: DeployServiceDto;

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'Values may use `${secret.NAME}` and `${<service>.url}` (same branch, else main)',
    example: {
      DATABASE_URL: 'postgres://app:${secret.DB_PASSWORD}@db:5432/app',
      API_URL: '${api.url}',
    },
  })
  @IsOptional()
  @IsStringRecord()
  env?: Record<string, string>;
}
