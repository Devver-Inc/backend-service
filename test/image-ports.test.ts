// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ImagePortsService } from 'src/projects/image-ports.service';

const { read } = new ImagePortsService();
const code = (expected: string) => (e: any) => e.response?.code === expected;

/** Answers by the end of the URL; anything else is a 404. */
function registry(t: any, answers: Record<string, unknown>) {
  const urls: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    urls.push(url);
    if (url.includes('token')) return Response.json({ token: 't' });
    const key = Object.keys(answers).find((end) => url.endsWith(end));
    return key
      ? Response.json(answers[key])
      : new Response('no', { status: 404 });
  });
  return urls;
}

test('reads the TCP ports of the amd64 image, lowest first', async (t) => {
  const urls = registry(t, {
    'manifests/1.0': {
      manifests: [
        { digest: 'arm', platform: { os: 'linux', architecture: 'arm64' } },
        { digest: 'amd', platform: { os: 'linux', architecture: 'amd64' } },
      ],
    },
    'manifests/amd': { config: { digest: 'cfg', size: 10 } },
    'blobs/cfg': {
      config: { ExposedPorts: { '9001/tcp': {}, '53/udp': {}, '900/tcp': {} } },
    },
  });
  assert.deepEqual(await read('redis:1.0'), [900, 9001]);
  assert.ok(
    urls.includes(
      'https://registry-1.docker.io/v2/library/redis/manifests/1.0',
    ),
  );
});

test('an image without EXPOSE has no port', async (t) => {
  registry(t, {
    'manifests/1': { config: { digest: 'cfg', size: 10 } },
    'blobs/cfg': { config: {} },
  });
  assert.deepEqual(await read('ghcr.io/me/worker:1'), []);
});

test('an unknown registry is refused before any request', async (t) => {
  const urls = registry(t, {});
  for (const image of ['10.0.0.1:5000/a:1', 'localhost/a:1', 'vault.svc/a:1'])
    await assert.rejects(read(image), code('REGISTRY_NOT_SUPPORTED'));
  assert.deepEqual(urls, []);
});

test('a missing image and a registry that is down are told apart', async (t) => {
  registry(t, {});
  await assert.rejects(read('nope/nope:1'), code('IMAGE_NOT_FOUND'));
  t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('down');
  });
  await assert.rejects(read('nope/nope:1'), code('REGISTRY_UNAVAILABLE'));
});
