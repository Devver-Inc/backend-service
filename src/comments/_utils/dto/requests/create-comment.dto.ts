import { Type } from 'class-transformer';
import {
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Optional } from 'class-validator-extended';
import { CreatePositionDto } from 'src/_utils/dto/requests/create-position.dto';

export class CreateCommentDto {
  @IsString()
  @MinLength(1)
  @MaxLength(5000)
  content: string;

  @Optional()
  @IsEmail()
  guestEmail?: string;

  @Optional()
  @IsString()
  @MaxLength(255)
  repo?: string;

  @Optional()
  @IsString()
  @MaxLength(255)
  branch?: string;

  @Optional()
  @Type(() => CreatePositionDto)
  @ValidateNested()
  position?: CreatePositionDto;
}
