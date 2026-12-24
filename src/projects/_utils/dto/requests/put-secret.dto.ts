import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { ENV_NAME_PATTERN } from '../../constants/service-patterns';

export class SecretParamsDto extends ProjectParamsDto {
  @ApiProperty({ example: 'DB_PASSWORD' })
  @Matches(ENV_NAME_PATTERN, { message: 'INVALID_SECRET_NAME' })
  @MaxLength(128, { message: 'INVALID_SECRET_NAME' })
  name: string;
}

export class PutSecretDto {
  @ApiProperty({
    description: 'Write-only: no route returns it. Empty and CHANGEME refused',
    example: 'hunter2',
  })
  @IsString()
  // The charts' ExternalSecret refuses these two: the pod would never start.
  @Matches(/^(?!\s*(changeme)?\s*$)/i, { message: 'INVALID_SECRET_VALUE' })
  @MaxLength(32_768)
  value: string;
}
