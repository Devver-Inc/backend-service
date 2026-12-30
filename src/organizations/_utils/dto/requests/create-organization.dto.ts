import { IsNotEmpty, IsString, MaxLength, MinLength } from 'class-validator';
import { Optional } from 'class-validator-extended';

export class CreateOrganizationDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(1)
  @MaxLength(128)
  name: string;

  @Optional()
  @IsString()
  @MaxLength(256)
  description?: string;
}
