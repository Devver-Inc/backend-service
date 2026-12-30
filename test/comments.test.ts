// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import ValidationPipeOptionsConfig from 'src/_utils/config/validation-pipe-options.config';
import { CommentsPaginatedQueryDto } from 'src/comments/_utils/dto/query/comments-paginated-query.dto';
import { CreateCommentDto } from 'src/comments/_utils/dto/requests/create-comment.dto';
import { CommentsExceptions } from 'src/comments/_utils/errors/comments-exceptions';
import { CommentsService } from 'src/comments/comments.service';
import { ProjectsExceptions } from 'src/projects/_utils/errors/projects-exceptions';
import { ProjectsService } from 'src/projects/projects.service';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const PREVIEW = `https://main--web--${PROJECT_ID}.preview.x.devver.app`;
const position = (pageUrl: string) => ({
  pageUrl,
  anchor: 'a',
  normX: 0,
  normY: 0,
  anchorOffsetX: 0,
  anchorOffsetY: 0,
});

const pipe = new ValidationPipe(ValidationPipeOptionsConfig);

function comment(pageUrl: string, overlayEnabled = true) {
  const service = new CommentsService(
    { create: async () => ({}) } as never,
    {
      findProjectById: async () => ({
        organizationId: 'org',
        teamMemberIds: [],
        overlayEnabled,
        overlayAccessControl: { commentPermission: 'email_required' },
      }),
    } as never,
    { toGetCommentDto: () => 'saved' } as never,
    {} as never,
    new CommentsExceptions(),
    { get: () => ({ K8S_BASE_DOMAIN: 'x.devver.app' }) } as never,
  );
  return pipe
    .transform(
      { content: 'hi', guestEmail: 'a@b.dev', position: position(pageUrl) },
      { type: 'body', metatype: CreateCommentDto },
    )
    .then((dto) => service.createComment(null, dto, PROJECT_ID));
}

test('a comment only links to a preview of its project', async () => {
  assert.equal(await comment(`${PREVIEW}/dashboard?a=1#/b`), 'saved');
  const other = PREVIEW.replace(PROJECT_ID, 'a'.repeat(24));
  for (const url of [
    'https://evil.com/dashboard',
    `https://evil.com/${PREVIEW}`,
    `${PREVIEW}.evil.com/`,
    `${PREVIEW}@evil.com/`,
    other,
  ]) {
    await assert.rejects(comment(url), { status: 400 }, url);
  }
  await assert.rejects(comment('javascript:alert(1)'), { status: 400 });
});

test('guests no longer comment once the overlay is off', async () => {
  await assert.rejects(comment(PREVIEW, false), /COMMENT_ACCESS_DENIED/);
});

test('comments are sorted by a known field only', async () => {
  const parse = (query: object) =>
    pipe.transform(query, {
      type: 'query',
      metatype: CommentsPaginatedQueryDto,
    });
  assert.equal((await parse({ sortBy: 'createdAt' })).sortBy, 'createdAt');
  assert.equal((await parse({})).sortBy, '_id');
  await assert.rejects(parse({ sortBy: '$where' }), { status: 400 });
});

test('an organization has 20 projects at most', async () => {
  const create = async (existing: number) => {
    const deleted: string[] = [];
    const service = new ProjectsService(
      {
        create: async () => ({ _id: PROJECT_ID }),
        countByOrganization: async () => existing + 1,
        deleteById: async (id: string) => void deleted.push(id),
      } as never,
      { toProjectLightDto: () => 'created' } as never,
      {} as never,
      new ProjectsExceptions(),
      ...([{}, {}, {}, {}, {}, {}, {}] as never[] as [
        never,
        never,
        never,
        never,
        never,
        never,
        never,
      ]),
    );
    (service as any).validateTeamMembersInOrganization = async () => {};
    (service as any).publishProjectManifest = async () => ({});
    const result = await service
      .createProject(
        { name: 'x' } as never,
        { id: 'u', currentOrganization: { id: 'org' } } as never,
      )
      .catch((error: Error) => error.message);
    return { result, deleted };
  };
  assert.deepEqual(await create(19), { result: 'created', deleted: [] });
  assert.deepEqual(await create(20), {
    result: 'TOO_MANY_PROJECTS',
    deleted: [PROJECT_ID],
  });
});
