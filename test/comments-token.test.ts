// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { NotFoundException } from '@nestjs/common';
import { generateKeyPair, jwtVerify } from 'jose';
import { CommentsExceptions } from 'src/comments/_utils/errors/comments-exceptions';
import { CommentsTokenGuard } from 'src/comments/_utils/guards/comments-token.guard';
import { CommentsTokenService } from 'src/comments/comments-token.service';
import { LogtoPayload } from 'src/logto/_utils/schemas/logto-payload.types';

const PROJECT = '6650a1b2c3d4e5f6a7b8c9d0';
const OTHER_PROJECT = '6650a1b2c3d4e5f6a7b8c9d1';
const ORIGIN = `https://main--web--${PROJECT}.preview.dev.devver.app`;

const organization = (id: string) => ({
  id,
  name: id,
  description: null,
  roles: [{ roleId: 'r', roleName: 'admin' }],
});
const user = {
  id: 'ana',
  currentOrganization: { id: 'org' },
  organizations: [organization('org'), organization('private-org')],
} as never;

const logto = {
  extractBearerTokenFromHeaders: ({ authorization = '' }) =>
    authorization.slice('Bearer '.length),
  createAuthInfo: async (payload: LogtoPayload) => payload,
} as never;
const service = new CommentsTokenService(
  {
    get: () => ({
      DEPLOY_AGENT_SECRET: 's'.repeat(32),
      K8S_BASE_DOMAIN: 'dev.devver.app',
    }),
  } as never,
  {
    findByProjectAndOrganizationId: async (project: string, org: string) => {
      if (project !== PROJECT || org !== 'org') throw new NotFoundException();
    },
  } as never,
  logto,
  new CommentsExceptions(),
);

const authOf = async (token: string, projectId: string, auth?: object) => {
  const request = {
    auth,
    params: { projectId },
    headers: { authorization: `Bearer ${token}` },
  };
  await new CommentsTokenGuard(logto, service).canActivate({
    switchToHttp: () => ({ getRequest: () => request }),
  } as never);
  return request.auth as LogtoPayload | null;
};

test('a comments token opens the comments of its project only', async () => {
  const { token } = await service.issue(user, ORIGIN);
  const auth = await authOf(token, PROJECT);
  assert.equal(auth?.sub, 'ana');
  assert.deepEqual(
    auth?.organizations.map((o) => o.id),
    ['org'],
  );
  assert.equal(await authOf(token, OTHER_PROJECT), null);
  assert.equal(await authOf(`${token}x`, PROJECT), null);
});

test('the user token is kept when there is one', async () => {
  const auth = { sub: 'logto' };
  assert.equal(await authOf('anything', PROJECT, auth), auth);
});

test('the rest of the API refuses a comments token', async () => {
  const { token } = await service.issue(user, ORIGIN);
  const { publicKey } = await generateKeyPair('ES384');
  await assert.rejects(jwtVerify(token, publicKey));
});

test('only a preview of a project of the organization gets a token', async () => {
  for (const origin of [
    'https://evil.com',
    `http://main--web--${PROJECT}.preview.dev.devver.app`,
    `${ORIGIN}.evil.com`,
    `https://evil.com/--${PROJECT}.preview.dev.devver.app`,
    `https://main--web--${PROJECT}.preview.devXdevver.app`,
  ]) {
    await assert.rejects(service.issue(user, origin), /NOT_A_PREVIEW/, origin);
  }
  await assert.rejects(
    service.issue(user, ORIGIN.replace(PROJECT, OTHER_PROJECT)),
    NotFoundException,
  );
});
