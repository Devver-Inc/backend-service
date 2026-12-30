// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { AddressInfo } from 'node:net';
import { after, before, test } from 'node:test';
import {
  Body,
  Controller,
  INestApplication,
  Module,
  Post,
  UploadedFile,
  ValidationPipe,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import validationPipeOptions from 'src/_utils/config/validation-pipe-options.config';
import { toMB } from 'src/_utils/file-size.helpers';
import { CreateOrganizationDto } from 'src/organizations/_utils/dto/requests/create-organization.dto';
import {
  ImagePipe,
  ImageUpload,
  RequiredImagePipe,
  UploadedImage,
} from 'src/storage/image-upload';

@Controller()
class UploadController {
  @Post()
  @ImageUpload('logoFile')
  create(
    @Body() dto: CreateOrganizationDto,
    @UploadedFile(ImagePipe) logo?: UploadedImage,
  ) {
    return { name: dto.name, type: logo?.mimetype, extension: logo?.extension };
  }

  @Post('logo')
  @ImageUpload('logoFile')
  logo(@UploadedFile(RequiredImagePipe) logo: UploadedImage) {
    return { size: logo.buffer.length };
  }
}

@Module({ controllers: [UploadController] })
class UploadModule {}

let app: INestApplication;
let url: string;
before(async () => {
  app = await NestFactory.create(UploadModule, { logger: false });
  app.useGlobalPipes(new ValidationPipe(validationPipeOptions));
  await app.listen(0, '127.0.0.1');
  url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
});
after(() => app.close());

const PNG = Buffer.from('\x89PNG\r\n\x1a\n', 'latin1');
const png = (megabytes: number) =>
  Buffer.concat([PNG, Buffer.alloc(toMB(megabytes))]);

async function send(path: string, files: Buffer[], type = 'image/png') {
  const body = new FormData();
  if (!path) body.append('name', 'Acme');
  for (const file of files) {
    body.append('logoFile', new Blob([new Uint8Array(file)], { type }), 'a');
  }
  const response = await fetch(`${url}/${path}`, { method: 'POST', body });
  return { status: response.status, body: await response.json() };
}

test('an organization is created with or without a logo', async () => {
  assert.deepEqual((await send('', [PNG])).body, {
    name: 'Acme',
    type: 'image/png',
    extension: 'png',
  });
  assert.deepEqual((await send('', [])).body, { name: 'Acme' });
});

test('a file above the limit is refused, and the next one passes', async () => {
  assert.equal((await send('logo', [png(7)])).status, 201);
  assert.equal((await send('logo', [png(20)])).status, 413);
  assert.equal((await send('logo', [PNG, PNG])).status, 400);
  assert.equal((await send('logo', [])).status, 400);
  assert.equal((await send('logo', [PNG])).status, 201);
});

test('the content decides what an image is, not the declared type', async () => {
  const zeros = Buffer.alloc(300);
  assert.equal((await send('logo', [zeros])).status, 400);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
  assert.equal((await send('logo', [svg], 'image/svg+xml')).status, 201);
});
