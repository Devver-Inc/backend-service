import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { LogtoService } from 'src/logto/logto.service';
import { CommentsTokenService } from '../../comments-token.service';

/** After the global guard: a caller without a Logto token may hold a comments token. */
@Injectable()
export class CommentsTokenGuard implements CanActivate {
  constructor(
    private readonly logtoService: LogtoService,
    private readonly commentsTokenService: CommentsTokenService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    if (request.auth) return true;
    try {
      request.auth = await this.commentsTokenService.authenticate(
        this.logtoService.extractBearerTokenFromHeaders(request.headers),
        request.params.projectId,
      );
    } catch {
      request.auth = null;
    }
    return true;
  }
}
