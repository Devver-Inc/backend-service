import { createHmac } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { jwtVerify, SignJWT } from 'jose';
import { EnvironmentVariables } from 'src/_utils/config/env.config';
import { escapeRegex } from 'src/_utils/functions/escape-regex.function';
import { decodeLogtoPayload } from 'src/logto/_utils/schemas/logto-payload.types';
import { AuthInfo } from 'src/logto/_utils/types/auth-info.types';
import { LogtoUserWithOrganizations } from 'src/logto/_utils/types/user-with-organization.type';
import { LogtoService } from 'src/logto/logto.service';
import { ProjectsService } from 'src/projects/projects.service';
import { CommentsTokenDto } from './_utils/dto/responses/comments-token.dto';
import { CommentsExceptions } from './_utils/errors/comments-exceptions';

const ISSUER = 'devver-comments';
const ALGORITHM = 'HS256';
const LIFETIME_SECONDS = 3600;

/**
 * The overlay runs inside the client's page, whose code can read any token it holds.
 * It gets this one instead of the user's: it only opens the comments of one project.
 */
@Injectable()
export class CommentsTokenService {
  private readonly key: Uint8Array;
  private readonly previewOrigin: RegExp;

  constructor(
    configService: ConfigService<EnvironmentVariables, true>,
    private readonly projectsService: ProjectsService,
    private readonly logtoService: LogtoService,
    private readonly exceptions: CommentsExceptions,
  ) {
    const { DEPLOY_AGENT_SECRET, K8S_BASE_DOMAIN } =
      configService.get('DEPLOY_AGENT');
    this.key = createHmac('sha256', DEPLOY_AGENT_SECRET)
      .update(ISSUER)
      .digest();
    this.previewOrigin = new RegExp(
      `^https://[a-z0-9-]+--([0-9a-f]{24})\\.preview\\.${escapeRegex(K8S_BASE_DOMAIN)}$`,
    );
  }

  async issue(
    user: LogtoUserWithOrganizations,
    origin: string,
  ): Promise<CommentsTokenDto> {
    const projectId = this.previewOrigin.exec(origin)?.[1];
    if (!projectId) throw this.exceptions.NOT_A_PREVIEW;
    const organizationId = user.currentOrganization.id;
    await this.projectsService.findByProjectAndOrganizationId(
      projectId,
      organizationId,
    );

    const expiresAt = Math.floor(Date.now() / 1000) + LIFETIME_SECONDS;
    const token = await new SignJWT({
      organization_id: organizationId,
      organizations: user.organizations.filter((o) => o.id === organizationId),
    })
      .setProtectedHeader({ alg: ALGORITHM })
      .setIssuer(ISSUER)
      .setAudience(projectId)
      .setSubject(user.id)
      .setExpirationTime(expiresAt)
      .sign(this.key);
    return { token, expiresAt };
  }

  async authenticate(token: string, projectId: string): Promise<AuthInfo> {
    const { payload } = await jwtVerify(token, this.key, {
      algorithms: [ALGORITHM],
      issuer: ISSUER,
      audience: projectId,
    });
    return this.logtoService.createAuthInfo(decodeLogtoPayload(payload));
  }
}
