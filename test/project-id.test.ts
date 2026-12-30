// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { ProjectParamsDto } from 'src/deploy-agent/_utils/dto/requests/agent-params.dto';
import { ProjectIdPipe } from 'src/_utils/pipes/project-id.pipe';

const LOWER = '6650a1b2c3d4e5f6a7b8c9d0';
const UPPER = '6650A1B2C3D4E5F6A7B8C9D0';

test('the pipe accepts a canonical id and rejects anything else', () => {
  const pipe = new ProjectIdPipe();
  assert.equal(pipe.transform(LOWER), LOWER);
  for (const bad of [UPPER, `${LOWER} `, `${LOWER}0`, 'xyz', '../p', '']) {
    assert.throws(() => pipe.transform(bad), BadRequestException, bad);
  }
});

test('ProjectParamsDto refuses an uppercase id', () => {
  const ok = validateSync(
    plainToInstance(ProjectParamsDto, { projectId: LOWER }),
  );
  assert.equal(ok.length, 0);
  const bad = validateSync(
    plainToInstance(ProjectParamsDto, { projectId: UPPER }),
  );
  assert.equal(bad.length, 1);
  assert.equal(bad[0].constraints?.matches, 'INVALID_PROJECT_ID');
});
