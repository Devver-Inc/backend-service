// Run: npm test
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { AxiosError, AxiosHeaders } from 'axios';
import { ArgoCdSyncService } from 'src/argocd/argocd-sync.service';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';
import { ServicesService } from 'src/projects/services.service';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const APP = `p-${PROJECT_ID}`;
const DAY_MS = 24 * 3600_000;

const httpError = (status: number, message = '') =>
  new AxiosError('x', 'ERR', undefined, undefined, {
    status,
    data: { message },
    statusText: '',
    headers: {},
    config: { headers: new AxiosHeaders() },
  });

/** The repository's behaviour in memory; `later` moves its clock. */
function jobStore() {
  const docs = new Map<string, any>();
  let offset = 0;
  let versions = 0;
  const now = () => Date.now() + offset;
  const settle = (job: any, change?: object) => {
    const doc = docs.get(job._id);
    if (!doc) return;
    if (doc.version === job.version) {
      if (change) Object.assign(doc, change);
      else docs.delete(job._id);
    }
    doc.lockedUntil = 0;
  };
  return {
    docs,
    later: (ms: number) => void (offset += ms),
    request: async (_id: string, request: any, runAt: Date) => {
      const doc = docs.get(_id) ?? { _id, lockedUntil: 0 };
      docs.set(_id, {
        ...doc,
        ...request,
        reload: request.reload || doc.reload,
        registry: request.registry || doc.registry,
        runAt,
        version: ++versions,
        attempts: 0,
        failed: false,
      });
    },
    claim: async () => {
      const doc = [...docs.values()].find(
        (d) => !d.failed && +d.runAt <= now() && d.lockedUntil <= now(),
      );
      if (!doc) return null;
      doc.lockedUntil = now() + 5 * 60_000;
      doc.attempts++;
      return { ...doc };
    },
    finish: async (job: any) => settle(job),
    postpone: async (job: any, change: object) => settle(job, change),
    delete: async (filter: any) => {
      for (const [id, doc] of docs) {
        if (id === filter._id || doc.projectId === filter.projectId) {
          docs.delete(id);
        }
      }
    },
  };
}

const idle = () => new Promise((resolve) => setTimeout(resolve, 20));

function setup() {
  const calls: string[] = [];
  const vault = new Map<string, any>();
  const services = new Map<string, any>();
  const jobs = jobStore();
  // What ESO copied from Vault, and what the running pod read at its start.
  const cluster = { secret: 'old', running: 'old' };
  const state = {
    failures: [] as AxiosError[],
    hangs: false,
    esoLate: false,
    vaultDies: false,
  };
  let refreshed = 0;

  /** A new backend process: only MongoDB, Vault and the cluster remain. */
  const boot = () => {
    const argo = {
      sync: async (app: string) => {
        calls.push(`sync ${app}`);
        if (state.hangs) await new Promise(() => {});
        const failure = state.failures.shift();
        if (failure) throw failure;
      },
      runResourceAction: async (_: string, r: any, action: string) => {
        calls.push(`${action} ${r.resourceName}`);
        if (state.esoLate) return;
        refreshed = Date.now() + 1000;
        const env = vault.get(`clients/${APP}/services/db`);
        if (env) cluster.secret = env.KEY;
      },
      getResourceManifest: async () => ({
        status: { refreshTime: new Date(refreshed).toISOString() },
      }),
      getResourceTree: async () => [
        {
          kind: 'Pod',
          name: 'deploy-agent-abc-1',
          parentRefs: [{ name: 'deploy-agent-abc' }],
        },
        { kind: 'Pod', name: 'db-0', parentRefs: [{ name: 'db' }] },
      ],
      deleteResource: async (_: string, r: any) => {
        calls.push(`delete ${r.resourceName}`);
        cluster.running = cluster.secret;
      },
    };
    const sync = new ArgoCdSyncService(argo as never, jobs as never);
    Object.assign(sync, {
      logger: { warn: () => {}, error: () => {} },
      sleep: async () => {},
    });
    const repository = {
      findByProject: async () => [...services.values()],
      put: async (projectId: string, spec: any, manifestStatus: string) => {
        services.set(spec.name, { projectId, ...spec, manifestStatus });
        return services.get(spec.name);
      },
      delete: async (_: string, name: string) => void services.delete(name),
    } as never;
    const vaultService = {
      read: async (path: string) => vault.get(path),
      write: async (path: string, env: unknown) => {
        vault.set(path, env);
        if (state.vaultDies) await new Promise(() => {});
      },
      delete: async (path: string) => void vault.delete(path),
    } as never;
    const config = {
      get: () => ({ K8S_BASE_DOMAIN: 'x', BACKEND_INTERNAL_URL: 'http://b' }),
    } as never;
    const backend = new ServicesService(
      repository,
      {
        pushServiceValuesYaml: async () => {},
        deleteServiceValuesYaml: async () => {},
      } as never,
      vaultService,
      sync,
      new EnvReferencesService({} as never, repository, vaultService, config),
      {} as never,
      {} as never,
      config,
    );
    const putKey = (KEY: string) =>
      backend.put(
        {
          _id: PROJECT_ID,
          size: 's',
          teamMemberIds: ['dev'],
          registries: [],
        } as never,
        'db',
        { image: 'postgres:17', env: { KEY } },
        {
          id: 'dev',
          selectedOrganizationRoles: [{ roleName: 'developer' }],
        } as never,
      );
    return { sync, backend, putKey };
  };
  /** The timer fires after `ms`. */
  const tick = async (sync: ArgoCdSyncService, ms: number) => {
    jobs.later(ms);
    await sync.runDue();
    await idle();
  };
  return { boot, tick, calls, jobs, cluster, state };
}

test('a new project waits for its Application, then syncs it once', async () => {
  const { boot, tick, calls, jobs, state } = setup();
  state.failures = [httpError(404), httpError(403)];
  const { sync } = boot();
  await sync.projectPublished(PROJECT_ID, {
    created: true,
    secretsChanged: true,
  });
  await idle();
  await tick(sync, 15_000);
  await tick(sync, 15_000);
  await tick(sync, 15_000);
  assert.deepEqual(calls, [`sync ${APP}`, `sync ${APP}`, `sync ${APP}`]);
  assert.equal(jobs.docs.size, 0);
});

test('changed secrets of the project recreate only the agent pod', async () => {
  const { boot, calls } = setup();
  const { sync } = boot();
  await sync.projectPublished(PROJECT_ID, {
    created: false,
    secretsChanged: true,
  });
  await idle();
  assert.deepEqual(calls, [
    `sync ${APP}`,
    'refresh deploy-agent-env',
    'delete deploy-agent-abc-1',
  ]);
});

test('without a secret change the pod keeps running, even if Argo already syncs', async () => {
  const { boot, calls, jobs, state } = setup();
  state.failures = [httpError(400, 'another operation is already in progress')];
  await boot().sync.servicePublished(PROJECT_ID, 'db', {
    secretsChanged: false,
  });
  await idle();
  assert.deepEqual(calls, [`sync ${APP}-db`]);
  assert.equal(jobs.docs.size, 0);
});

test('a new registry login refreshes the pull Secret and leaves the pod running', async () => {
  const { boot, calls } = setup();
  await boot().sync.registryLoginChanged(PROJECT_ID, 'db');
  await idle();
  assert.deepEqual(calls, [`sync ${APP}-db`, 'refresh db-registry']);
});

test('a new env reaches the pod when the backend stops before Argo is done', async () => {
  const { boot, tick, cluster, jobs, state } = setup();
  const first = boot();
  await first.putKey('old');
  await idle();
  state.hangs = true;
  await first.putKey('new');
  await idle();
  assert.equal(cluster.running, 'old');

  state.hangs = false;
  await tick(boot().sync, 5 * 60_000);
  assert.equal(cluster.running, 'new');
  assert.equal(jobs.docs.size, 0);
});

test('a new env reaches the pod when the backend stops right after writing it', async () => {
  const { boot, tick, cluster, state } = setup();
  const first = boot();
  await first.putKey('old');
  await idle();
  state.vaultDies = true;
  void first.putKey('new');
  await idle();
  await tick(boot().sync, 2 * 60_000);
  assert.equal(cluster.running, 'new');
});

test('a new env reaches the pod after an Argo error or a late ESO', async () => {
  const { boot, tick, calls, cluster, state } = setup();
  const { sync, putKey } = boot();
  await putKey('old');
  await idle();
  state.failures = [httpError(500)];
  await putKey('new');
  await idle();
  assert.equal(cluster.running, 'old');
  await tick(sync, 15_000);
  assert.equal(cluster.running, 'new');

  calls.length = 0;
  state.esoLate = true;
  const realNow = Date.now;
  try {
    let skipped = 0;
    Date.now = () => realNow() + (skipped += 10_000);
    await putKey('newer');
    await idle();
  } finally {
    Date.now = realNow;
  }
  // Restarted now, it would read the old value again.
  assert.ok(!calls.includes('delete db-0'));
  state.esoLate = false;
  await tick(sync, 10 * 60_000);
  assert.equal(cluster.running, 'newer');
});

test('an env changed during a run is applied by the next one', async () => {
  const { boot, tick, jobs, cluster } = setup();
  const { sync, putKey } = boot();
  await putKey('old');
  await idle();
  await putKey('new');
  const [job] = jobs.docs.values();
  assert.ok(job.lockedUntil);
  await putKey('newer');
  await idle();
  await tick(sync, 0);
  assert.equal(cluster.running, 'newer');
  assert.equal(jobs.docs.size, 0);
});

test('it stops after a day of failures, and forgets a deleted service', async () => {
  const { boot, tick, jobs, state } = setup();
  const { sync, backend } = boot();
  state.failures = Array.from({ length: 400 }, () => httpError(500));
  await sync.servicePublished(PROJECT_ID, 'db', { secretsChanged: true });
  await idle();
  jobs.docs.get(`${APP}-db`).attempts = 299;
  await tick(sync, DAY_MS);
  assert.equal(jobs.docs.get(`${APP}-db`).failed, true);

  await sync.servicePublished(PROJECT_ID, 'db', { secretsChanged: true });
  assert.equal(jobs.docs.get(`${APP}-db`).failed, false);
  await (backend as any).delete(PROJECT_ID, { name: 'db', image: 'x:1' });
  assert.equal(jobs.docs.size, 0);
});
