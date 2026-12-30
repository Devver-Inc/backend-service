import { ApiProperty } from '@nestjs/swagger';

export class CommentsTokenDto {
  @ApiProperty({
    description:
      "Accepted only by the comments routes of the preview's project",
  })
  token: string;

  @ApiProperty({ description: 'Unix time, in seconds' })
  expiresAt: number;
}
