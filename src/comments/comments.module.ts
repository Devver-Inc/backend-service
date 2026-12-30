import { forwardRef, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ProjectsModule } from 'src/projects/projects.module';
import { UsersModule } from 'src/users/users.module';
import { CommentsTokenController } from './comments-token.controller';
import { CommentsTokenService } from './comments-token.service';
import { CommentsController } from './comments.controller';
import { CommentsMapper } from './comments.mapper';
import { CommentsRepository } from './comments.repository';
import { Comment, CommentSchema } from './comments.schema';
import { CommentsExceptions } from './_utils/errors/comments-exceptions';
import { CommentsService } from './comments.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      {
        name: Comment.name,
        schema: CommentSchema,
      },
    ]),
    forwardRef(() => ProjectsModule),
    UsersModule,
  ],
  controllers: [CommentsController, CommentsTokenController],
  providers: [
    CommentsService,
    CommentsTokenService,
    CommentsMapper,
    CommentsRepository,
    CommentsExceptions,
  ],
})
export class CommentsModule {}
