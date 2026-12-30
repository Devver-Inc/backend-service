import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

@Injectable()
export class CommentsExceptions {
  COMMENT_ACCESS_DENIED = new ForbiddenException('COMMENT_ACCESS_DENIED');
  INVALID_PAGE_URL = new BadRequestException('INVALID_PAGE_URL');
  NOT_A_PREVIEW = new BadRequestException('NOT_A_PREVIEW');
}
