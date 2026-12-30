import { IsNumber, IsString, IsUrl, MaxLength } from 'class-validator';

export class CreatePositionDto {
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(2048)
  pageUrl: string;

  @IsString()
  @MaxLength(5000)
  anchor: string;

  @IsNumber()
  normX: number;

  @IsNumber()
  normY: number;

  @IsNumber()
  anchorOffsetX: number;

  @IsNumber()
  anchorOffsetY: number;
}
