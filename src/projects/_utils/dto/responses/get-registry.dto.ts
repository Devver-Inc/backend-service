import { ApiProperty } from '@nestjs/swagger';

export class GetRegistryDto {
  @ApiProperty({ example: 'ghcr.io' })
  host: string;

  @ApiProperty({ example: 'my-user' })
  username: string;
}
