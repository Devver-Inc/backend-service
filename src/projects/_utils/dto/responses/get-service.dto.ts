import { ApiProperty } from '@nestjs/swagger';
import {
  ManifestStatus,
  ServicePort,
  ServiceVolume,
  Size,
} from 'src/projects/project.types';

export class GetServicePortDto implements ServicePort {
  @ApiProperty({ example: 'http' })
  name: string;

  @ApiProperty({ example: 3001 })
  port: number;

  @ApiProperty({ example: true })
  public: boolean;

  @ApiProperty({
    nullable: true,
    example: 'https://auth--6650a1b2c3d4e5f6a7b8c9d0.preview.devver.app',
  })
  url: string | null;
}

export class GetServiceVolumeDto implements ServiceVolume {
  @ApiProperty({ example: '/var/lib/postgresql/data' })
  path: string;

  @ApiProperty({ example: '5Gi' })
  size: string;
}

export class GetServiceDto {
  @ApiProperty({ example: 'db' })
  name: string;

  @ApiProperty({
    nullable: true,
    example: 'postgres:17-alpine',
    description: "null: the service runs the project's code",
  })
  image: string | null;

  @ApiProperty({ enum: Size })
  size: Size;

  @ApiProperty({ type: () => GetServicePortDto, isArray: true })
  ports: GetServicePortDto[];

  @ApiProperty({ type: () => GetServiceVolumeDto, nullable: true })
  volume: GetServiceVolumeDto | null;

  @ApiProperty({ example: ['db'] })
  links: string[];

  @ApiProperty({ type: [String] })
  command: string[];

  @ApiProperty({ type: [String] })
  args: string[];

  @ApiProperty({
    example: ['POSTGRES_PASSWORD'],
    description: 'Names only: values are never returned',
  })
  envNames: string[];

  @ApiProperty({ enum: ManifestStatus })
  manifestStatus: ManifestStatus;

  @ApiProperty()
  createdAt: Date;

  @ApiProperty()
  updatedAt: Date;
}

export class UsageDto {
  @ApiProperty({ example: 4096 })
  memoryMi: number;

  @ApiProperty({ example: 1000 })
  cpuMillis: number;

  @ApiProperty({ example: 20 })
  diskGi: number;
}

export class ProjectServicesDto {
  @ApiProperty({ type: () => UsageDto, description: 'From the project size' })
  quota: UsageDto;

  @ApiProperty({
    type: () => UsageDto,
    description: 'Reserved by the services',
  })
  usage: UsageDto;

  @ApiProperty({ type: () => GetServiceDto, isArray: true })
  services: GetServiceDto[];
}

export class GetImagePortsDto {
  @ApiProperty({ type: Number, isArray: true, example: [9000, 9001] })
  ports: number[];
}
