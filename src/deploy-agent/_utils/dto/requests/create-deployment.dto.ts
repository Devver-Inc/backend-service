import { Type } from 'class-transformer';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MinLength,
  ValidateNested,
} from 'class-validator';
import {
  BRANCH_PATTERN,
  COMMIT_PATTERN,
  ROOT_COMMIT_PATTERN,
} from '../../constants/validation-patterns';
import { ServiceConfig, Services } from '../../types/agent.types';
import { ExactlyOneService } from '../../validators/exactly-one-service.validator';
import { IsStringRecord } from '../../validators/is-string-record.validator';

export class ServiceConfigDto implements ServiceConfig {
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
}

export class ServicesDto implements Services {
  @ApiPropertyOptional({ type: () => ServiceConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServiceConfigDto)
  api?: ServiceConfigDto;

  @ApiPropertyOptional({ type: () => ServiceConfigDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServiceConfigDto)
  web?: ServiceConfigDto;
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
      'Replace the nearest deployed ancestor of the same service instead of creating a new deployment; with none, it is a new one',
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

  @ApiProperty({ type: () => ServicesDto })
  @ExactlyOneService()
  @ValidateNested()
  @Type(() => ServicesDto)
  service: ServicesDto;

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
