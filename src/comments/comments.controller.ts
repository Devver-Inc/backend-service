import {
  Body,
  Controller,
  Get,
  HttpStatus,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ProjectIdPipe } from 'src/_utils/pipes/project-id.pipe';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ApiResponseDecorator } from 'src/_utils/decorators/api-response.decorator';
import { RateLimitGuard } from 'src/_utils/guards/rate-limit.guard';
import { PaginationDto } from 'src/_utils/pagination/responses/pagination.dto';
import { OptionalConnectedUserWithOrgs } from 'src/logto/_utils/decorator/connected-user.decorator';
import { Public } from 'src/logto/_utils/decorator/public.decorator';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { CommentsPaginatedQueryDto } from './_utils/dto/query/comments-paginated-query.dto';
import { CreateCommentDto } from './_utils/dto/requests/create-comment.dto';
import { GetCommentDto } from './_utils/dto/responses/get-comment.dto';
import { CommentsTokenGuard } from './_utils/guards/comments-token.guard';
import { CommentsService } from './comments.service';

@ApiBearerAuth()
@ApiTags('Comments')
// Public: the overlay on preview hosts reads and posts comments, logged in or not.
@Public()
@UseGuards(CommentsTokenGuard)
@Controller('projects/:projectId/comments')
export class CommentsController {
  constructor(private readonly commentsService: CommentsService) {}

  @Get()
  @ApiOperation({ summary: 'Get comments for a project' })
  @ApiResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'COMMENT_ACCESS_DENIED',
  })
  @ApiResponseDecorator(GetCommentDto)
  @ApiParam({ name: 'projectId', description: 'ID of the project' })
  async getComments(
    @OptionalConnectedUserWithOrgs() user: LogtoUserWithOrganizations | null,
    @Query() query: CommentsPaginatedQueryDto,
    @Param('projectId', ProjectIdPipe) projectId: string,
  ): Promise<PaginationDto<GetCommentDto[]>> {
    return this.commentsService.getComments(user, query, projectId);
  }

  @Post()
  @UseGuards(RateLimitGuard)
  @ApiOperation({ summary: 'Create comment' })
  @ApiResponse({
    status: HttpStatus.TOO_MANY_REQUESTS,
    description: 'TOO_MANY_REQUESTS',
  })
  @ApiResponse({
    status: HttpStatus.FORBIDDEN,
    description: 'COMMENT_ACCESS_DENIED',
  })
  @ApiParam({ name: 'projectId', description: 'ID of the project' })
  async createComment(
    @OptionalConnectedUserWithOrgs() user: LogtoUserWithOrganizations | null,
    @Param('projectId', ProjectIdPipe) projectId: string,
    @Body() dto: CreateCommentDto,
  ): Promise<GetCommentDto> {
    return this.commentsService.createComment(user, dto, projectId);
  }
}
