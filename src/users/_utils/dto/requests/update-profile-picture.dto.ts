import { ApiProperty } from '@nestjs/swagger';

/** For Swagger: the file is not in the body, the route reads it. */
export class UpdateProfilePictureDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  profilePictureFile: unknown;
}
