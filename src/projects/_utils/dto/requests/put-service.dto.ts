import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { IsStringRecord } from 'src/deploy-agent/_utils/validators/is-string-record.validator';
import { Size } from 'src/projects/project.types';
import {
  IMAGE_PATTERN,
  PORT_NAME_PATTERN,
  SERVICE_NAME_PATTERN,
  VOLUME_PATH_PATTERN,
  VOLUME_SIZE_PATTERN,
} from '../../constants/service-patterns';

export class ServiceParamsDto extends ProjectParamsDto {
  @ApiProperty({ example: 'db' })
  @Matches(SERVICE_NAME_PATTERN, { message: 'INVALID_SERVICE_NAME' })
  name: string;
}

export class ServicePortDto {
  @ApiProperty({ example: 'http' })
  @Matches(PORT_NAME_PATTERN, { message: 'INVALID_PORT_NAME' })
  name: string;

  @ApiProperty({ example: 3001, description: 'The port the image listens on' })
  @IsInt()
  @Min(1)
  @Max(65535)
  port: number;

  @ApiPropertyOptional({
    default: false,
    description: 'Give the port a public HTTPS URL (HTTP services only)',
  })
  @IsOptional()
  @IsBoolean()
  public?: boolean;
}

export class ServiceVolumeDto {
  @ApiProperty({
    example: '/var/lib/postgresql/data',
    description: 'The folder whose files survive a restart',
  })
  @Matches(VOLUME_PATH_PATTERN, { message: 'INVALID_VOLUME_PATH' })
  path: string;

  @ApiProperty({ example: '5Gi' })
  @Matches(VOLUME_SIZE_PATTERN, { message: 'INVALID_VOLUME_SIZE' })
  size: string;
}

export class ImagePortsQueryDto {
  @ApiProperty({ example: 'postgres:17-alpine' })
  @Matches(IMAGE_PATTERN, { message: 'INVALID_IMAGE' })
  image: string;
}

export class PutServiceDto {
  @ApiPropertyOptional({
    example: 'postgres:17-alpine',
    description:
      "Image with its tag; a private one needs a login for its registry (`/registries`). Without it the service runs the project's code, and only `size` is allowed",
  })
  @IsOptional()
  @Matches(IMAGE_PATTERN, { message: 'INVALID_IMAGE' })
  image?: string;

  @ApiPropertyOptional({
    enum: Size,
    description: '`s` by default for an image, `m` for code',
  })
  @IsOptional()
  @IsEnum(Size)
  size?: Size;

  @ApiPropertyOptional({
    type: () => ServicePortDto,
    isArray: true,
    description: 'The first one is the main port; none for a worker',
  })
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ArrayUnique((port: ServicePortDto) => port.name)
  @ArrayUnique((port: ServicePortDto) => port.port)
  @ValidateNested({ each: true })
  @Type(() => ServicePortDto)
  ports?: ServicePortDto[];

  @ApiPropertyOptional({
    type: () => ServiceVolumeDto,
    description: 'Only if the service keeps data; fixed at creation',
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ServiceVolumeDto)
  volume?: ServiceVolumeDto;

  @ApiPropertyOptional({
    example: ['db'],
    description: 'Services of the project this one connects to',
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique()
  @Matches(SERVICE_NAME_PATTERN, { each: true, message: 'INVALID_LINK' })
  links?: string[];

  @ApiPropertyOptional({ description: "Replaces the image's ENTRYPOINT" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  command?: string[];

  @ApiPropertyOptional({ description: "Replaces the image's CMD" })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  args?: string[];

  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: { type: 'string' },
    description:
      'Values may use `${secret.NAME}` and `${<service>.url}`, replaced when this is sent',
    example: { POSTGRES_PASSWORD: '${secret.DB_PASSWORD}' },
  })
  @IsOptional()
  @IsStringRecord()
  env?: Record<string, string>;
}
