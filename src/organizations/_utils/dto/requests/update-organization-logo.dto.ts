import { ApiProperty } from '@nestjs/swagger';

/** For Swagger: the file is not in the body, the route reads it. */
export class UpdateOrganizationLogoDto {
  @ApiProperty({ type: 'string', format: 'binary' })
  logoFile: unknown;
}
