import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { REGISTRY_HOST_PATTERN } from '../../constants/service-patterns';

export class RegistryParamsDto extends ProjectParamsDto {
  @ApiProperty({
    example: 'ghcr.io',
    description: 'As written in the image; `docker.io` for Docker Hub',
  })
  @Matches(REGISTRY_HOST_PATTERN, { message: 'INVALID_REGISTRY' })
  host: string;
}

export class PutRegistryDto {
  @ApiProperty({ example: 'my-user' })
  // Basic auth ends the username at the first colon.
  @Matches(/^[^:\s]{1,255}$/, { message: 'INVALID_USERNAME' })
  username: string;

  @ApiProperty({
    description:
      'Write-only: no route returns it. Prefer a token that can only read images',
  })
  @IsString()
  @MinLength(1)
  @MaxLength(16_384)
  password: string;
}
