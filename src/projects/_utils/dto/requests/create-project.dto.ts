import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  IsArray,
  IsEnum,
  IsNotEmpty,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Optional } from 'class-validator-extended';
import { Size } from 'src/projects/project.types';
import { OverlayAccessControlDto } from './overlay-access-control.dto';

export class CreateProjectDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(128)
  name: string;

  @Optional()
  @IsString()
  @MaxLength(256)
  description?: string;

  @ApiPropertyOptional({
    enum: Size,
    default: Size.S,
    description: 'Resources shared by everything the project runs',
  })
  @Optional()
  @IsEnum(Size)
  size?: Size;

  @IsArray()
  @IsString({ each: true })
  teamMemberIds: string[];

  @ValidateNested()
  @Type(() => OverlayAccessControlDto)
  overlayAccessControl: OverlayAccessControlDto;
}
