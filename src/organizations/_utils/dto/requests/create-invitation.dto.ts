import {
  IsArray,
  IsEmail,
  IsNotEmpty,
  IsNumber,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { Optional } from 'class-validator-extended';

export class CreateInvitationDto {
  @IsEmail()
  @IsNotEmpty()
  invitee: string;

  @Optional()
  @IsNumber()
  @Min(1)
  @Max(720)
  expiresInHours?: number = 72;

  @Optional()
  @IsString()
  @MaxLength(500)
  message?: string;

  @Optional()
  @IsArray()
  @IsString({ each: true })
  organizationRoleIds?: string[];
}
