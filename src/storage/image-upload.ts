import {
  applyDecorators,
  BadRequestException,
  Injectable,
  PipeTransform,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiConsumes } from '@nestjs/swagger';
import { toKB, toMB } from 'src/_utils/file-size.helpers';

export interface UploadedImage {
  buffer: Buffer;
  mimetype: string;
  extension: string;
}

const SVG = 'image/svg+xml';

function imageType(
  buffer: Buffer,
  declared: string,
): Pick<UploadedImage, 'mimetype' | 'extension'> | undefined {
  const text = (start: number, end: number) =>
    buffer.toString('latin1', start, end);
  if (text(0, 3) === '\xff\xd8\xff') {
    return { mimetype: 'image/jpeg', extension: 'jpg' };
  }
  if (text(0, 8) === '\x89PNG\r\n\x1a\n') {
    return { mimetype: 'image/png', extension: 'png' };
  }
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') {
    return { mimetype: 'image/webp', extension: 'webp' };
  }
  if (text(0, 4) === 'GIF8') return { mimetype: 'image/gif', extension: 'gif' };
  // Text: nothing to recognize it by.
  if (declared === SVG) return { mimetype: SVG, extension: 'svg' };
  return undefined;
}

/** One image in `field`, held in memory: the limits apply while it is read. */
export const ImageUpload = (field: string) =>
  applyDecorators(
    UseInterceptors(
      FileInterceptor(field, {
        limits: {
          fileSize: toMB(8),
          files: 1,
          fields: 20,
          fieldSize: toKB(16),
        },
      }),
    ),
    ApiConsumes('multipart/form-data'),
  );

@Injectable()
export class ImagePipe implements PipeTransform {
  transform(file?: {
    buffer: Buffer;
    mimetype: string;
  }): UploadedImage | undefined {
    if (!file) return undefined;
    const type = imageType(file.buffer, file.mimetype);
    if (!type) throw new BadRequestException('INVALID_IMAGE');
    return { buffer: file.buffer, ...type };
  }
}

@Injectable()
export class RequiredImagePipe extends ImagePipe {
  transform(file?: { buffer: Buffer; mimetype: string }): UploadedImage {
    const image = super.transform(file);
    if (!image) throw new BadRequestException('IMAGE_REQUIRED');
    return image;
  }
}
