import { ApiProperty } from '@nestjs/swagger';
import { IsString, MaxLength } from 'class-validator';

export class CreateCommentsTokenDto {
  @ApiProperty({
    description: 'Origin of the preview page that shows the overlay',
    example:
      'https://main--web--6650a1b2c3d4e5f6a7b8c9d0.preview.dev.devver.app',
  })
  @IsString()
  @MaxLength(300)
  origin: string;
}
