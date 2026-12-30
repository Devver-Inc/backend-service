// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { load } from 'js-yaml';
import {
  ServiceParamsDto,
  PutServiceDto,
} from 'src/projects/_utils/dto/requests/put-service.dto';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';
import { parsePodLogs } from 'src/argocd/argocd.requests';
import { ServicesService } from 'src/projects/services.service';
import { ProjectValuesYamlGenerator } from 'src/projects/infrastructure/project-values-yaml.generator';
import { ManifestStatus, Size } from 'src/projects/project.types';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const HOST = `${PROJECT_ID}.preview.x.devver.app`;
const dev = {
  id: 'dev',
  selectedOrganizationRoles: [{ roleName: 'developer' }],
} as never;
const project = (size = Size.S, overlayEnabled = true) =>
  ({
    _id: PROJECT_ID,
    size,
    teamMemberIds: ['dev'],
    organizationId: 'org',
    overlayEnabled,
    registries: [],
  }) as never;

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
  const state = { gitDown: false, argoDown: false };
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
  const config = {
    get: () => ({
      K8S_BASE_DOMAIN: 'x.devver.app',
      BACKEND_INTERNAL_URL: 'http://b',
    }),
  } as never;
  const deployed: any[] = [];
  const deployments = {
    findDeployments: async (f: { serviceName?: string }) =>
      deployed.filter((d) => d.serviceName === f.serviceName),
    deleteDeployments: async (f: { serviceName: string }) =>
      void deployed.splice(
        0,
        deployed.length,
        ...deployed.filter((d) => d.serviceName !== f.serviceName),
      ),
  } as never;
  const service = new ServicesService(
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
      envWillChange: async () => {},
      serviceDeleted: async () => {},
    } as never,
    new EnvReferencesService(deployments, repository, vaultService, config),
    deployments,
    {
      getPodLogs: async (...args: unknown[]) => {
        if (state.argoDown) throw new Error('argo is down');
        return JSON.stringify(args);
      },
    } as never,
    config,
  );
  (service as any).logger = { error: () => {}, warn: () => {} };
  return { service, docs, vault, git, published, state, deployed };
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
      requests: { cpu: '100m', memory: '256Mi' },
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
  // Exactly full: web and api, a database, three more images.
  for (const name of ['web', 'api']) {
    await service.put(project(), name, {}, dev);
  }
  await service.put(project(), 'db', { ...DB, env: undefined }, dev);
  for (const name of ['a', 'b']) {
    await service.put(project(), name, { image: 'nginx:1' }, dev);
  }
  await service.put(
    project(),
    'c',
    { image: 'nginx:1', volume: { path: '/d', size: '15Gi' } },
    dev,
  );
  const { usage, quota } = await service.list(project());
  assert.deepEqual(usage, quota);
  await assert.rejects(
    service.put(project(), 'e', { image: 'nginx:1', env: { A: '1' } }, dev),
    (e: any) =>
      code('QUOTA_EXCEEDED')(e) &&
      e.response.usage.memoryMi === 4608 &&
      e.response.quota.memoryMi === 4096,
  );
  await assert.rejects(
    service.ensureCode(project(), 'worker'),
    code('QUOTA_EXCEEDED'),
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

test('a code service is an agent pod, created by its first deploy', async () => {
  const { service, git, docs, published, state } = setup();
  state.gitDown = true;
  await service.ensureCode(project(), 'web');
  assert.equal(docs.get('web').manifestStatus, ManifestStatus.FAILED);
  state.gitDown = false;
  await service.ensureCode(project(), 'web');
  await service.ensureCode(project(), 'web');
  assert.deepEqual(published, [['agent-web', { secretsChanged: false }]]);
  assert.deepEqual([...git.keys()], ['agent-web']);

  const values = load(git.get('agent-web')!) as any;
  assert.equal(values.name, 'agent-web');
  assert.equal(values.agent, true);
  assert.equal(values.image, undefined);
  assert.equal(values.env.DEVVER_SERVICE_NAME, 'web');
  assert.deepEqual(values.secretEnv, { vaultKey: 'app' });
  assert.equal(values.volume, undefined);
  // The limit is its size (1024 Mi) plus our agent, which the usage leaves out.
  assert.deepEqual(values.resources, {
    requests: { cpu: '150m', memory: '384Mi' },
    limits: { cpu: '1000m', memory: '1152Mi' },
  });
  assert.deepEqual((await service.list(project())).usage, {
    memoryMi: 1024,
    cpuMillis: 250,
    diskGi: 0,
  });
  const host = new RegExp(values.ports[0].hostRegexp);
  assert.ok(host.test(`feat-x--web--${HOST}`));
  assert.ok(!host.test(`feat-x--api--${HOST}`));
  assert.ok(!host.test(`web--${HOST}`));
  assert.ok(!host.test(`a--web--${PROJECT_ID}.previewXx.devver.app`));
});

test('a code service has only a size, and never becomes an image', async () => {
  const { service, git } = setup();
  await assert.rejects(
    service.put(project(), 'web', { env: { A: '1' } }, dev),
    code('IMAGE_REQUIRED'),
  );
  const web = await service.put(project(), 'web', { size: Size.L }, dev);
  assert.equal(web.image, null);
  assert.match(git.get('agent-web')!, /memory: 2176Mi/);
  await assert.rejects(
    service.put(project(), 'web', { image: 'nginx:1' }, dev),
    code('SERVICE_KIND_IMMUTABLE'),
  );
  await assert.rejects(
    service.put(project(), 'x', { image: 'nginx:1', links: ['web'] }, dev),
    code('LINK_NOT_FOUND'),
  );
  await service.put(project(), 'db', DB, dev);
  await assert.rejects(
    service.put(project(), 'db', {}, dev),
    code('SERVICE_KIND_IMMUTABLE'),
  );
  await assert.rejects(
    service.ensureCode(project(), 'db'),
    code('SERVICE_IS_IMAGE'),
  );
});

test('deleting a code service deletes its deployments and their env, not the others', async () => {
  const { service, docs, vault, git, deployed } = setup();
  await service.put(project(), 'web', {}, dev);
  deployed.push(
    { serviceName: 'web', deploymentId: 'd1' },
    { serviceName: 'api', deploymentId: 'd2' },
  );
  for (const id of ['d1', 'd2']) {
    vault.set(`clients/p-${PROJECT_ID}/deployments/${id}`, { A: '1' });
  }
  await service.remove(project(), 'web');
  assert.equal(docs.size + git.size, 0);
  assert.deepEqual(
    [...vault.keys()],
    [`clients/p-${PROJECT_ID}/deployments/d2`],
  );
  assert.deepEqual(
    deployed.map((d) => d.deploymentId),
    ['d2'],
  );
});

test('volumes count in the quota and never change after creation', async () => {
  const { service } = setup();
  await assert.rejects(
    service.put(
      project(),
      'db',
      { ...DB, volume: { path: '/d', size: '21Gi' } },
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
      plainToInstance(ServiceParamsDto, { projectId: PROJECT_ID, name }),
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
    !validateSync(plainToInstance(PutServiceDto, { image: 'nginx:1', ...body }))
      .length;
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

test('the quota of the namespace is the project size plus the git pod and the agents', () => {
  const values = load(
    new ProjectValuesYamlGenerator().generateAppValues(
      { id: PROJECT_ID, name: 'x', size: Size.M },
      { id: 'org', name: 'Org' },
    ),
  ) as any;
  assert.deepEqual(values.quota, {
    memory: '10752Mi',
    cpu: '2125m',
    storage: '45Gi',
  });
  assert.deepEqual(values.resources, {
    requests: { memory: '128Mi', cpu: '50m' },
    limits: { memory: '512Mi', cpu: '500m' },
  });
  // Without it the chart renders no preview route to the git pod.
  assert.equal(values.container.env.DEVVER_PREVIEW_DOMAIN, undefined);
});

test('turning the overlay off rewrites the code services only', async () => {
  const { service, git, published } = setup();
  await service.put(project(), 'db', DB, dev);
  await service.put(project(), 'web', { size: Size.L }, dev);
  const widget = () =>
    (load(git.get('agent-web')!) as any).env.DEVVER_WIDGET_URL;
  const db = git.get('db');
  assert.ok(widget());

  published.length = 0;
  await service.republishCode(project(Size.S, false));
  assert.equal(widget(), undefined);
  assert.equal(
    (load(git.get('agent-web')!) as any).resources.limits.memory,
    '2176Mi',
  );
  assert.equal(git.get('db'), db);
  assert.deepEqual(published, [['agent-web', { secretsChanged: false }]]);

  await service.republishCode(project());
  assert.ok(widget());
});

test('logs of an image service, for who may deploy', async () => {
  const { service, state } = setup();
  await service.put(project(), 'db', DB, dev);
  await service.ensureCode(project(), 'web');
  const app = `p-${PROJECT_ID}`;
  assert.deepEqual(JSON.parse(await service.logs(project(), 'db', dev)), [
    `${app}-db`,
    { namespace: app, podName: 'db-0', container: 'service' },
    200,
  ]);
  const viewer = {
    id: 'v',
    selectedOrganizationRoles: [{ roleName: 'viewer' }],
  } as never;
  await assert.rejects(
    service.logs(project(), 'db', viewer),
    code('PUSH_NOT_ALLOWED'),
  );
  await assert.rejects(
    service.logs(project(), 'web', dev),
    code('SERVICE_IS_CODE'),
  );
  await assert.rejects(
    service.logs(project(), 'nope', dev),
    code('SERVICE_NOT_FOUND'),
  );
  state.argoDown = true;
  await assert.rejects(
    service.logs(project(), 'db', dev),
    code('LOGS_UNAVAILABLE'),
  );
});

test('the Argo log stream becomes plain text', () => {
  const line = (content: string, last = false) =>
    JSON.stringify({ result: { content, last } });
  assert.equal(
    parsePodLogs(
      [line('a'), line(''), line('b'), line('', true), ''].join('\n'),
    ),
    'a\n\nb\n',
  );
  assert.throws(
    () => parsePodLogs(JSON.stringify({ error: { message: 'boom' } })),
    /boom/,
  );
});
