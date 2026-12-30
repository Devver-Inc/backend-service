// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { load } from 'js-yaml';
import { RegistryParamsDto } from 'src/projects/_utils/dto/requests/put-registry.dto';
import { parseImage } from 'src/projects/_utils/functions/image-reference.function';
import { RegistriesService } from 'src/projects/registries.service';
import { ServicesService } from 'src/projects/services.service';

const ID = '6650a1b2c3d4e5f6a7b8c9d0';
const VAULT_PATH = `clients/p-${ID}/registries`;
const code = (expected: string) => (e: any) =>
  (e.response?.code ?? e.message) === expected;
const image = (name: string, ref: string) => ({
  name,
  image: ref,
  size: 's',
  ports: [],
  volume: null,
  links: [],
  command: [],
  args: [],
  envNames: [],
  manifestStatus: 'pushed',
});

function setup(services: any[] = []) {
  const project: any = { _id: ID, size: 's', registries: [] };
  const vault = new Map<string, any>();
  const git = new Map<string, any>();
  const refreshed: string[] = [];
  const vaultService = {
    read: async (path: string) => vault.get(path),
    write: async (path: string, data: unknown) => void vault.set(path, data),
    delete: async (path: string) => void vault.delete(path),
  };
  const servicesService = new ServicesService(
    {
      findByProject: async () => services,
      put: async (_: string, spec: any) => spec,
    } as never,
    {
      pushServiceValuesYaml: async (_: string, name: string, yaml: string) =>
        void git.set(name, load(yaml)),
    } as never,
    vaultService as never,
    {
      servicePublished: () => {},
      registryLoginChanged: (_: string, name: string) =>
        void refreshed.push(name),
    } as never,
    {} as never,
    {} as never,
    {} as never,
    {
      get: () => ({ K8S_BASE_DOMAIN: 'x', BACKEND_INTERNAL_URL: 'b' }),
    } as never,
  );
  const registries = new RegistriesService(
    {
      setRegistries: async (_: string, list: unknown[]) =>
        Object.assign(project, { registries: list }),
    } as never,
    servicesService,
    vaultService as never,
  );
  return { registries, project, vault, git, refreshed };
}

test('a login goes to Vault only, and to the services of its registry', async () => {
  const { registries, project, vault, git, refreshed } = setup([
    image('app', 'ghcr.io/me/app:1'),
    image('db', 'postgres:17'),
  ]);
  await registries.put(project, 'ghcr.io', { username: 'me', password: 'pw' });
  const { auths } = JSON.parse(vault.get(VAULT_PATH).dockerconfigjson);
  assert.deepEqual(auths, {
    'ghcr.io': { username: 'me', password: 'pw', auth: 'bWU6cHc=' },
  });
  assert.deepEqual([...git.keys()], ['app']);
  assert.deepEqual(git.get('app').registryAuth, { vaultKey: 'registries' });
  assert.deepEqual(refreshed, ['app']);
  assert.deepEqual(registries.list(project), [
    { host: 'ghcr.io', username: 'me' },
  ]);
  assert.doesNotMatch(JSON.stringify([project, [...git]]), /pw|bWU6cHc=/);
});

test('logins of several registries live together; replacing one keeps the others', async () => {
  const { registries, project, vault } = setup();
  await registries.put(project, 'docker.io', { username: 'a', password: '1' });
  await registries.put(project, 'ghcr.io', { username: 'b', password: '2' });
  await registries.put(project, 'docker.io', { username: 'c', password: '3' });
  const { auths } = JSON.parse(vault.get(VAULT_PATH).dockerconfigjson);
  assert.deepEqual(Object.keys(auths).sort(), [
    'ghcr.io',
    'https://index.docker.io/v1/',
  ]);
  assert.equal(auths['https://index.docker.io/v1/'].password, '3');
  assert.equal(await registries.authFor(project, 'me/app:1'), 'Yzoz');
  assert.equal(
    await registries.authFor(project, 'quay.io/me/app:1'),
    undefined,
  );
});

test('a login in use cannot be deleted; the last one leaves nothing in Vault', async () => {
  const services = [image('app', 'ghcr.io/me/app:1')];
  const { registries, project, vault } = setup(services);
  await registries.put(project, 'ghcr.io', { username: 'me', password: 'pw' });
  await assert.rejects(
    registries.remove(project, 'ghcr.io'),
    code('REGISTRY_IN_USE'),
  );
  services.pop();
  await registries.remove(project, 'ghcr.io');
  assert.equal(vault.has(VAULT_PATH), false);
  assert.deepEqual(project.registries, []);
  await assert.rejects(
    registries.remove(project, 'ghcr.io'),
    code('REGISTRY_NOT_FOUND'),
  );
});

test('the registry of an image, and which names are accepted', () => {
  const host = (ref: string) => parseImage(ref).host;
  assert.equal(host('postgres:17'), 'docker.io');
  assert.equal(host('me/app:1'), 'docker.io');
  assert.equal(host('docker.io/me/app:1'), 'docker.io');
  assert.equal(host('registry.me.com:5000/app:1'), 'registry.me.com:5000');
  const valid = (value: string) =>
    !validateSync(
      plainToInstance(RegistryParamsDto, { projectId: ID, host: value }),
    ).length;
  for (const ok of [
    'ghcr.io',
    'docker.io',
    'registry.me.com:5000',
    'a--b.me.com',
  ])
    assert.ok(valid(ok), ok);
  for (const ko of ['ghcr', 'https://ghcr.io', 'ghcr.io/me', '__proto__', ''])
    assert.ok(!valid(ko), ko);
});
