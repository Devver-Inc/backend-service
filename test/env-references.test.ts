// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';
import { PutSecretDto } from 'src/projects/_utils/dto/requests/put-secret.dto';
import { SecretsService } from 'src/projects/secrets.service';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const HOST = `${PROJECT_ID}.preview.x.devver.app`;

function setup() {
  const vault = new Map<string, Record<string, string>>();
  const vaultService = {
    read: async (path: string) => vault.get(path),
    write: async (path: string, data: Record<string, string>) =>
      void vault.set(path, data),
    delete: async (path: string) => void vault.delete(path),
  } as never;
  const service = new EnvReferencesService(
    {
      findDeployments: async () => [
        { branch: 'main', serviceName: 'api' },
        { branch: 'feat/x', serviceName: 'api' },
        { branch: null, serviceName: 'worker' },
      ],
    } as never,
    {
      findByProject: async () => [
        {
          name: 'db',
          image: 'x:1',
          ports: [{ name: 'pg', port: 5432, public: false }],
        },
        { name: 'api', image: null, ports: [] },
        {
          name: 'auth',
          image: 'x:1',
          ports: [{ name: 'http', port: 1, public: true }],
        },
      ],
    } as never,
    vaultService,
    { get: () => ({ K8S_BASE_DOMAIN: 'x.devver.app' }) } as never,
  );
  (service as any).logger = { warn: () => {} };
  return { service, vault, vaultService };
}

const web = (branch: string | null) => ({
  name: 'web',
  host: `self--${HOST}`,
  branch,
});

test('a service URL is the one of the same branch, else of main', async () => {
  const { service } = setup();
  const url = async (branch: string | null) =>
    (await service.resolve(PROJECT_ID, { U: '${api.url}/v1' }, web(branch))).U;
  assert.equal(await url('feat/x'), `https://feat-x--api--${HOST}/v1`);
  assert.equal(await url('other'), `https://main--api--${HOST}/v1`);
  assert.equal(await url(null), `https://main--api--${HOST}/v1`);
});

test('own URL and public images resolve; anything else is left as written', async () => {
  const { service } = setup();
  const env = {
    SELF: '${web.url}',
    AUTH: '${auth.url}',
    SHELL: '${HOME} $PATH ${api.port}',
  };
  assert.deepEqual(await service.resolve(PROJECT_ID, env, web('main')), {
    SELF: `https://self--${HOST}`,
    AUTH: `https://auth--${HOST}`,
    SHELL: env.SHELL,
  });
});

test('a missing reference stops a deploy, but not what already runs', async () => {
  const { service } = setup();
  const missing = (value: string, code: string, name: string) =>
    assert.rejects(
      service.resolve(PROJECT_ID, { A: value }, web('main')),
      (e: any) => e.response.code === code && e.response.names.join() === name,
    );
  await missing('${secret.NOPE}', 'SECRET_NOT_FOUND', 'NOPE');
  await missing('${db.url}', 'SERVICE_URL_NOT_FOUND', 'db');
  await missing('${worker.url}', 'SERVICE_URL_NOT_FOUND', 'worker');
  assert.deepEqual(
    await service.resolveKnown(
      PROJECT_ID,
      { A: '${secret.NOPE}', B: '${api.url}' },
      web('main'),
    ),
    { A: '${secret.NOPE}', B: `https://main--api--${HOST}` },
  );
});

test('a secret is stored in Vault only, used by name, and gone once deleted', async () => {
  const { service, vaultService } = setup();
  const names = new Set<string>();
  const secrets = new SecretsService(
    {
      addSecretName: async (_: string, name: string) => void names.add(name),
      removeSecretName: async (_: string, name: string) =>
        void names.delete(name),
    } as never,
    vaultService,
  );
  const project = () => ({ _id: PROJECT_ID, secretNames: [...names] }) as never;
  const env = { URL: 'pg://a:${secret.PW}@db' };
  await secrets.put(PROJECT_ID, 'PW', 's3');
  assert.deepEqual(secrets.list(project()), ['PW']);
  assert.deepEqual(await service.resolve(PROJECT_ID, env, web(null)), {
    URL: 'pg://a:s3@db',
  });
  await secrets.remove(project(), 'PW');
  await assert.rejects(secrets.remove(project(), 'PW'), /SECRET_NOT_FOUND/);
  await assert.rejects(service.resolve(PROJECT_ID, env, web(null)));
});

test('a secret value the charts refuse is refused', () => {
  const ok = (value: unknown) =>
    !validateSync(plainToInstance(PutSecretDto, { value })).length;
  for (const value of ['', '  ', 'changeme', ' CHANGEME ', 1]) {
    assert.ok(!ok(value), String(value));
  }
  for (const value of ['x', 'changeme2', 'line\nline', ' a ']) {
    assert.ok(ok(value), value);
  }
});
