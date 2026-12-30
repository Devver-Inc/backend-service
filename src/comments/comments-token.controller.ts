import { Body, Controller, HttpStatus, Post } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { Protect } from 'src/_utils/decorators/protect.decorator';
import { ConnectedUserWithOrgs } from 'src/logto/_utils/decorator/connected-user.decorator';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { CreateCommentsTokenDto } from './_utils/dto/requests/create-comments-token.dto';
import { CommentsTokenDto } from './_utils/dto/responses/comments-token.dto';
import { CommentsTokenService } from './comments-token.service';

@ApiTags('Comments')
@Controller('comments-token')
export class CommentsTokenController {
  constructor(private readonly commentsTokenService: CommentsTokenService) {}

  @Protect()
  @Post()
  @ApiOperation({
    summary: 'Token for the overlay of a preview: comments of its project only',
  })
  @ApiResponse({ status: HttpStatus.CREATED, type: CommentsTokenDto })
  @ApiResponse({
    status: HttpStatus.BAD_REQUEST,
    description: 'NOT_A_PREVIEW',
  })
  @ApiResponse({
    status: HttpStatus.NOT_FOUND,
    description: 'PROJECT_NOT_FOUND',
  })
  createCommentsToken(
    @ConnectedUserWithOrgs() user: LogtoUserWithOrganizations,
    @Body() { origin }: CreateCommentsTokenDto,
  ): Promise<CommentsTokenDto> {
    return this.commentsTokenService.issue(user, origin);
  }
}
