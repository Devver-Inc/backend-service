// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ValidationPipe } from '@nestjs/common';
import ValidationPipeOptionsConfig from 'src/_utils/config/validation-pipe-options.config';
import { toMongoPage } from 'src/_utils/pagination/pagination.mapper';
import { ProjectsPaginatedQueryDto } from 'src/projects/_utils/dto/query/projects-paginated-query.dto';

const pipe = new ValidationPipe(ValidationPipeOptionsConfig);
const parse = (query: Record<string, string>) =>
  pipe.transform(query, {
    type: 'query',
    metatype: ProjectsPaginatedQueryDto,
  }) as Promise<ProjectsPaginatedQueryDto>;

test('a page of a list', async () => {
  const query = {
    page: '3',
    pageSize: '20',
    sortBy: 'name',
    sortDirection: 'ASC',
  };
  assert.deepEqual(toMongoPage(await parse(query)), {
    sort: { name: 1 },
    skip: 40,
    limit: 20,
  });
  assert.deepEqual(toMongoPage(await parse({})), {
    sort: { _id: -1 },
    skip: 0,
    limit: 10,
  });
});

test('an unknown parameter is a 400, whatever its name', async () => {
  for (const name of ['limit', 'skip', 'toMongoDbSort', 'foo']) {
    await assert.rejects(parse({ [name]: '1' }), { status: 400 });
  }
});
