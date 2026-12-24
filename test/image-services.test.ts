// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { load } from 'js-yaml';
import {
  ImageServiceParamsDto,
  PutImageServiceDto,
} from 'src/projects/_utils/dto/requests/put-image-service.dto';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';
import { ImageServicesService } from 'src/projects/image-services.service';
import { ProjectValuesYamlGenerator } from 'src/projects/infrastructure/project-values-yaml.generator';
import { ManifestStatus, Size } from 'src/projects/project.types';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const HOST = `${PROJECT_ID}.preview.x.devver.app`;
const dev = {
  id: 'dev',
  selectedOrganizationRoles: [{ roleName: 'developer' }],
} as never;
const project = (size = Size.S) =>
  ({ _id: PROJECT_ID, size, teamMemberIds: ['dev'] }) as never;

const DB = {
  image: 'postgres:17-alpine',
  ports: [{ name: 'pg', port: 5432 }],
  volume: { path: '/var/lib/postgresql/data', size: '5Gi' },
  env: { POSTGRES_PASSWORD: 'hunter2' },
};

function setup() {
  const docs = new Map<string, any>();
  const vault = new Map<string, Record<string, string>>();
  const git = new Map<string, string>();
  const published: unknown[] = [];
  const state = { gitDown: false };
  const repository = {
    findByProject: async () => [...docs.values()],
    put: async (projectId: string, spec: any, manifestStatus: string) => {
      docs.set(spec.name, { projectId, ...spec, manifestStatus });
      return docs.get(spec.name);
    },
    delete: async (_: string, name: string) => void docs.delete(name),
  } as never;
  const vaultService = {
    read: async (path: string) => vault.get(path),
    write: async (path: string, env: Record<string, string>) =>
      void vault.set(path, env),
    delete: async (path: string) => void vault.delete(path),
  } as never;
  const config = { get: () => ({ K8S_BASE_DOMAIN: 'x.devver.app' }) } as never;
  const service = new ImageServicesService(
    repository,
    {
      pushServiceValuesYaml: async (_: string, name: string, yaml: string) => {
        if (state.gitDown) throw new Error('github is down');
        git.set(name, yaml);
      },
      deleteServiceValuesYaml: async (_: string, name: string) =>
        void git.delete(name),
    } as never,
    vaultService,
    {
      servicePublished: (...args: unknown[]) =>
        void published.push(args.slice(1)),
    } as never,
    new EnvReferencesService(
      { findDeployments: async () => [] } as never,
      repository,
      vaultService,
      config,
    ),
    config,
  );
  (service as any).logger = { error: () => {} };
  return { service, docs, vault, git, published, state };
}

const code = (expected: string) => (e: any) =>
  (e.response?.code ?? e.message) === expected;

test('an image becomes a values.yaml; its env goes to Vault only', async () => {
  const { service, vault, git, docs } = setup();
  const dto = await service.put(project(), 'db', DB, dev);
  assert.deepEqual(load(git.get('db')!), {
    project: { id: PROJECT_ID },
    name: 'db',
    image: { repository: 'postgres', tag: '17-alpine' },
    ports: [{ name: 'pg', port: 5432 }],
    links: [],
    secretEnv: { vaultKey: 'services/db' },
    volume: DB.volume,
    resources: {
      requests: { cpu: '125m', memory: '512Mi' },
      limits: { cpu: '500m', memory: '512Mi' },
    },
  });
  assert.deepEqual(vault.get(`clients/p-${PROJECT_ID}/services/db`), DB.env);
  assert.deepEqual(dto.envNames, ['POSTGRES_PASSWORD']);
  for (const seen of [
    git.get('db'),
    JSON.stringify(dto),
    JSON.stringify([...docs.values()]),
  ]) {
    assert.doesNotMatch(seen!, /hunter2/);
  }
});

test('public ports get a URL: the main one the service name, the others name-port', async () => {
  const { service, git } = setup();
  const auth = await service.put(
    project(),
    'auth',
    {
      image: 'localhost:5000/svhd/logto:1.47.0',
      ports: [
        { name: 'http', port: 3001, public: true },
        { name: 'admin', port: 3002, public: true },
        { name: 'metrics', port: 9000 },
      ],
    },
    dev,
  );
  assert.deepEqual(
    auth.ports.map((p) => p.url),
    [`https://auth--${HOST}`, `https://auth-admin--${HOST}`, null],
  );
  const values = load(git.get('auth')!) as any;
  assert.equal(values.ports[1].host, `auth-admin--${HOST}`);
  assert.deepEqual(values.image, {
    repository: 'localhost:5000/svhd/logto',
    tag: '1.47.0',
  });
  assert.equal(values.secretEnv, undefined);
  await assert.rejects(
    service.put(
      project(),
      'auth-admin',
      { image: 'nginx:1', ports: [{ name: 'web', port: 80, public: true }] },
      dev,
    ),
    code('PUBLIC_URL_TAKEN'),
  );
});

test('services are added until the project size is full, then refused before anything is written', async () => {
  const { service, git, vault } = setup();
  for (const name of ['a', 'b', 'c', 'd']) {
    await service.put(project(), name, { image: 'nginx:1' }, dev);
  }
  await assert.rejects(
    service.put(project(), 'e', { image: 'nginx:1', env: { A: '1' } }, dev),
    (e: any) =>
      code('QUOTA_EXCEEDED')(e) &&
      e.response.usage.memoryMi === 4608 &&
      e.response.quota.memoryMi === 4096,
  );
  assert.equal(git.has('e'), false);
  assert.equal(vault.size, 0);
  // Replacing one counts it once; a bigger project has room.
  await service.put(project(), 'a', { image: 'nginx:2' }, dev);
  await service.put(project(Size.M), 'e', { image: 'nginx:1' }, dev);
  await assert.rejects(
    service.assertProjectFits(PROJECT_ID, Size.S),
    code('QUOTA_EXCEEDED'),
  );
});

test('volumes count in the quota and never change after creation', async () => {
  const { service } = setup();
  await assert.rejects(
    service.put(
      project(),
      'db',
      { ...DB, volume: { path: '/d', size: '11Gi' } },
      dev,
    ),
    code('QUOTA_EXCEEDED'),
  );
  await service.put(project(), 'db', DB, dev);
  await service.put(project(), 'db', { ...DB, size: Size.M }, dev);
  for (const volume of [undefined, { ...DB.volume, size: '6Gi' }]) {
    await assert.rejects(
      service.put(project(), 'db', { ...DB, volume }, dev),
      code('VOLUME_IMMUTABLE'),
    );
  }
});

test('without env the current one stays; only a changed env restarts the pod', async () => {
  const { service, vault, git, published, state } = setup();
  const { env: _, ...noEnv } = DB;
  await service.put(project(), 'db', DB, dev);
  await service.put(project(), 'db', noEnv, dev);
  assert.equal(vault.size, 1);
  assert.match(git.get('db')!, /vaultKey: services\/db/);
  const rotated = { ...DB, env: { POSTGRES_PASSWORD: 'other' } };
  await service.put(project(), 'db', rotated, dev);

  // Env written, push failed: the retry must still restart the pod.
  state.gitDown = true;
  const failed = await service.put(project(), 'db', DB, dev);
  assert.equal(failed.manifestStatus, ManifestStatus.FAILED);
  state.gitDown = false;
  await service.put(project(), 'db', DB, dev);

  await service.put(project(), 'db', { ...DB, env: {} }, dev);
  assert.equal(vault.size, 0);
  assert.deepEqual(
    published.map(([, change]: any) => change.secretsChanged),
    [false, false, true, true, false],
  );
});

test('references in the env of an image are resolved before Vault', async () => {
  const { service, vault } = setup();
  const auth = {
    image: 'svhd/logto:1',
    ports: [{ name: 'http', port: 3001, public: true }],
    env: { ENDPOINT: '${auth.url}', PASS: 'x-${secret.PW}' },
  };
  await assert.rejects(
    service.put(project(), 'auth', auth, dev),
    (e: any) => code('SECRET_NOT_FOUND')(e) && e.response.names.join() === 'PW',
  );
  assert.equal(vault.size, 0);
  vault.set(`clients/p-${PROJECT_ID}/secrets/PW`, { value: 'a$&b' });
  await service.put(project(), 'auth', auth, dev);
  assert.deepEqual(vault.get(`clients/p-${PROJECT_ID}/services/auth`), {
    ENDPOINT: `https://auth--${HOST}`,
    PASS: 'x-a$&b',
  });
});

test('an env the chart would refuse is refused here, without its value', async () => {
  const { service } = setup();
  await assert.rejects(
    service.put(
      project(),
      'x',
      {
        image: 'nginx:1',
        env: { EMPTY: ' ', PASS: 'changeme', 'A-B': 'v', OK: 'v' },
      },
      dev,
    ),
    (e: any) => {
      assert.deepEqual(e.response.names, ['EMPTY', 'PASS', 'A-B']);
      return e.response.code === 'INVALID_ENV';
    },
  );
});

test('a linked service must exist and cannot be deleted while linked', async () => {
  const { service, docs, vault, git } = setup();
  const auth = { image: 'svhd/logto:1', links: ['db'] };
  await assert.rejects(
    service.put(project(), 'auth', auth, dev),
    code('LINK_NOT_FOUND'),
  );
  await service.put(project(), 'db', DB, dev);
  await service.put(project(), 'auth', auth, dev);
  await assert.rejects(service.remove(project(), 'db'), code('SERVICE_IN_USE'));
  await service.remove(project(), 'auth');
  await service.remove(project(), 'db');
  assert.equal(docs.size + vault.size + git.size, 0);
  await assert.rejects(
    service.remove(project(), 'db'),
    code('SERVICE_NOT_FOUND'),
  );
});

test('only who may deploy writes a service or opens a tunnel', async () => {
  const { service } = setup();
  await service.put(project(), 'db', DB, dev);
  const outsider = {
    id: 'other',
    selectedOrganizationRoles: [{ roleName: 'developer' }],
  } as never;
  await assert.rejects(
    service.put(project(), 'db', DB, outsider),
    /PUSH_NOT_ALLOWED/,
  );
  await assert.rejects(
    service.tunnelPort(project(), 'db', null, outsider),
    /PUSH_NOT_ALLOWED/,
  );
  assert.equal(await service.tunnelPort(project(), 'db', null, dev), 5432);
  await assert.rejects(
    service.tunnelPort(project(), 'db', 'nope', dev),
    /PORT_NOT_FOUND/,
  );
});

test('request validation', () => {
  const nameOk = (name: string) =>
    !validateSync(
      plainToInstance(ImageServiceParamsDto, { projectId: PROJECT_ID, name }),
    ).length;
  for (const name of ['db', 'a', 'auth-db', 'abcdefghijklmno']) {
    assert.ok(nameOk(name), name);
  }
  for (const name of [
    'deploy-agent',
    'agent',
    'agent-web',
    'a--b',
    'Db',
    '1db',
    'db-',
    '../x',
    'abcdefghijklmnop',
  ]) {
    assert.ok(!nameOk(name), name);
  }

  const bodyOk = (body: object) =>
    !validateSync(
      plainToInstance(PutImageServiceDto, { image: 'nginx:1', ...body }),
    ).length;
  for (const image of [
    'postgres:17-alpine',
    'quay.io/keycloak/keycloak:26.4',
    'ghcr.io/a_b/c--d:v1',
    'reg.io:5000/x:1',
  ]) {
    assert.ok(bodyOk({ image }), image);
  }
  for (const image of [
    'postgres',
    'reg.io:5000/x',
    'x@sha256:' + 'a'.repeat(64),
    'x:1 --privileged',
    '-x:1',
    'X:1',
  ]) {
    assert.ok(!bodyOk({ image }), image);
  }
  assert.ok(bodyOk({ volume: DB.volume, ports: DB.ports }));
  for (const path of ['/', 'data', '/a/../b', '/a/..', '/a b']) {
    assert.ok(!bodyOk({ volume: { path, size: '5Gi' } }), path);
  }
  for (const size of ['0Gi', '5', '5Mi', '5000Gi']) {
    assert.ok(!bodyOk({ volume: { path: '/d', size } }), size);
  }
  assert.ok(
    !bodyOk({
      ports: [
        { name: 'a', port: 1 },
        { name: 'a', port: 2 },
      ],
    }),
  );
  assert.ok(
    !bodyOk({
      ports: [
        { name: 'a', port: 1 },
        { name: 'b', port: 1 },
      ],
    }),
  );
  assert.ok(!bodyOk({ env: { A: 1 } }));
});

test('the project size becomes the quota of its namespace', () => {
  const values = load(
    new ProjectValuesYamlGenerator().generateAppValues(
      { id: PROJECT_ID, name: 'x', size: Size.M },
      { id: 'org', name: 'Org' },
      { previewDomain: 'preview.x', backendUrl: 'http://b' },
    ),
  ) as any;
  assert.deepEqual(values.quota, {
    memory: '8192Mi',
    cpu: '2000m',
    storage: '40Gi',
  });
  assert.deepEqual(values.resources, {
    requests: { memory: '1024Mi', cpu: '500m' },
    limits: { memory: '2048Mi', cpu: '2000m' },
  });
});
