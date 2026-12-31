// Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ServiceUnavailableException } from '@nestjs/common';
import { DeployActivityService } from 'src/deploy-agent/deploy-activity.service';
import { DeployAgentMapper } from 'src/deploy-agent/deploy-agent.mapper';
import { replacedCommits } from 'src/deploy-agent/_utils/functions/replaced-commits.function';
import { DeployAgentService } from 'src/deploy-agent/deploy-agent.service';
import { EnvReferencesService } from 'src/deploy-agent/env-references.service';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const ROOT = 'a'.repeat(40);
const C1 = '1'.repeat(40);
const C2 = '2'.repeat(40);

function sse(...events: [string, unknown][]) {
  const text = events
    .map(([e, d]) => `event: ${e}\ndata: ${JSON.stringify(d)}\n\n`)
    .join('');
  return {
    text: async () => text,
    body: (async function* () {
      yield new TextEncoder().encode(text);
    })(),
  };
}

function setup(
  docs: Record<string, unknown>[],
  stream: ReturnType<typeof sse> | Error = sse(
    ['phase', { phase: 'checkout' }],
    ['done', {}],
  ),
  parentId: string | null = 'p1',
) {
  const calls = {
    parentOf: [] as unknown[],
    put: [] as unknown[],
    created: [] as any[],
    marked: [] as unknown[],
    merged: [] as unknown[],
    amended: [] as unknown[],
    ensured: [] as string[],
    runs: [] as any[],
    env: [] as string[],
    controlled: [] as unknown[],
    stopped: [] as unknown[],
    removed: [] as unknown[],
  };
  const repository = {
    findDeployments: async (f: {
      status?: string;
      repo?: string;
      serviceName?: string;
    }) =>
      docs.filter(
        (d) =>
          (!f.status || d.status === f.status) &&
          (!f.serviceName || d.serviceName === f.serviceName) &&
          (!f.repo || d.repo === f.repo),
      ),
    findDeployment: async (_: string, id: string) =>
      docs.find((d) => d.deploymentId === id) ?? null,
    createDeployment: async (d: unknown) => void calls.created.push(d),
    amendDeployment: async (...a: unknown[]) =>
      void calls.amended.push(a.slice(1)),
    markDeployment: async (...a: unknown[]) =>
      void calls.marked.push(a.slice(1)),
    setStopped: async (...a: unknown[]) => void calls.stopped.push(a.slice(1)),
    deleteDeployment: async (_: string, id: string) => {
      calls.removed.push(id);
      docs.splice(
        docs.findIndex((d) => d.deploymentId === id),
        1,
      );
    },
  };
  const requests = {
    parentOf: async (_: string, __: string, body: unknown) => (
      calls.parentOf.push(body),
      { parentDeploymentId: parentId }
    ),
    mergeCommits: async (...a: unknown[]) => (
      calls.merged.push(a.slice(1)),
      { commit: 'f'.repeat(40) }
    ),
    control: async (...a: unknown[]) => void calls.controlled.push(a.slice(1)),
    deleteDeployment: async () => {},
    putDeployment: async (
      _: string,
      service: string,
      id: string,
      body: unknown,
    ) => {
      calls.put.push({ service, id, body });
      if (stream instanceof Error) throw stream;
      return stream;
    },
  };
  const project = async () => ({ organizationId: 'org', teamMembers: [] });
  const vault = {
    write: async () => void calls.env.push('write'),
    delete: async () => void calls.env.push('delete'),
    read: async () => ({ FROM_VAULT: '1' }),
  } as never;
  const config = { get: () => ({ K8S_BASE_DOMAIN: 'x.devver.app' }) } as never;
  const service = new DeployAgentService(
    repository as never,
    requests as never,
    {} as never,
    { assertProjectAccess: project, assertCanPush: project } as never,
    vault,
    new EnvReferencesService(
      repository as never,
      { findByProject: async () => [] } as never,
      vault,
      config,
    ),
    {
      ensureCode: async (_: unknown, name: string) =>
        void calls.ensured.push(name),
    } as never,
    new DeployActivityService({
      create: async (run: unknown) => void calls.runs.push(run),
    } as never),
    { succeededOf: async () => [] } as never,
    config,
  );
  const written: string[] = [];
  const response = {
    destroyed: false,
    writableEnded: false,
    status() {},
    setHeader() {},
    flushHeaders() {},
    write: (c: string | Uint8Array) =>
      void written.push(
        typeof c === 'string' ? c : new TextDecoder().decode(c),
      ),
    end() {
      this.writableEnded = true;
    },
  };
  const user = {
    id: 'u',
    selectedOrganizationRoles: [{ roleName: 'admin' }],
  } as never;
  return { service, calls, response: response as never, user, written };
}

const ready = (id: string, commit: string, repo = ROOT) => ({
  deploymentId: id,
  repo,
  commit,
  status: 'ready',
  serviceName: 'web',
  service: {},
});

test('a deploy is a new deployment whose parent comes from the ready ones of its repo', async () => {
  const { service, calls, response, user, written } = setup(
    [
      ready('d1', C1),
      ready('d2', C2, 'b'.repeat(40)),
      { ...ready('d3', C2), status: 'failed' },
    ],
    undefined,
    'd1',
  );
  await service.deploy(
    PROJECT_ID,
    { rootCommit: ROOT, commit: C2, service: { name: 'web' } } as never,
    user,
    response,
  );
  assert.deepEqual(calls.parentOf, [
    { commit: C2, candidates: [{ deploymentId: 'd1', commit: C1 }] },
  ]);
  assert.equal(calls.created[0].parentDeploymentId, 'd1');
  assert.equal(calls.created[0].secondParentDeploymentId, null);
  assert.equal(calls.created[0].commit, C2);
  assert.deepEqual(calls.marked, [[calls.created[0].deploymentId, 'ready']]);
  assert.match(
    written[0],
    /^event: deployment\ndata: .*"parentDeploymentId":"d1"/,
  );
});

test('a failed deploy is kept, marked failed in the phase that broke', async () => {
  const stream = sse(
    ['phase', { phase: 'checkout' }],
    ['failed', { code: 'INSTALL_FAILED', message: 'x', logs: 'npm ERR!' }],
  );
  const { service, calls, response, user } = setup([], stream);
  await service.deploy(
    PROJECT_ID,
    { rootCommit: ROOT, commit: C1, service: { name: 'web' } } as never,
    user,
    response,
  );
  assert.deepEqual(calls.marked, [
    [
      calls.created[0].deploymentId,
      'failed',
      'install',
      undefined,
      { error: 'x', errorLogs: 'npm ERR!' },
    ],
  ]);
});

test('the logs of a failed deployment are the output of the step that failed', async () => {
  const failed = { ...ready('d1', C1), status: 'failed' };
  const { service, user } = setup([
    { ...failed, errorLogs: 'npm ERR!' },
    { ...failed, deploymentId: 'd2' },
  ]);
  assert.equal(await service.getLogs(PROJECT_ID, 'd1', user), 'npm ERR!');
  assert.equal(await service.getLogs(PROJECT_ID, 'd2', user), '');
});

test('an amend replaces the commit before it, a redeploy in place replaces nothing', () => {
  const run = (commit: string, minute: number) => ({
    deploymentId: 'd1',
    commit,
    startedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    durationMs: 1000,
  });
  const C3 = '3'.repeat(40);
  assert.deepEqual(
    replacedCommits([run(C3, 9), run(C2, 6), run(C2, 3), run(C1, 0)], C3),
    [
      { commit: C2, replacedAt: new Date('2026-01-01T00:09:01Z') },
      { commit: C1, replacedAt: new Date('2026-01-01T00:03:01Z') },
    ],
  );
  assert.deepEqual(
    replacedCommits([run(C1, 6), run(C2, 3), run(C1, 0)], C1).map(
      ({ commit }) => commit,
    ),
    [C2],
  );
});

test('merge rejects what the local server rejects', async () => {
  const docs = [
    ready('d1', C1),
    ready('d2', C2),
    ready('d3', C1),
    ready('d4', C2, 'b'.repeat(40)),
    { ...ready('d5', C2), status: 'failed' },
  ];
  const { service, response, user } = setup(docs);
  const merge = (a: string, b: string) =>
    service.merge(
      PROJECT_ID,
      { firstDeploymentId: a, secondDeploymentId: b },
      user,
      response,
    );
  await assert.rejects(merge('d1', 'd1'), /SAME_DEPLOYMENT/);
  await assert.rejects(merge('d1', 'nope'), /DEPLOYMENT_NOT_FOUND/);
  await assert.rejects(merge('d1', 'd4'), /DIFFERENT_REPOSITORIES/);
  await assert.rejects(merge('d1', 'd5'), /DEPLOYMENT_NOT_READY/);
  await assert.rejects(merge('d1', 'd3'), /SAME_REVISION/);
});

test('merge deploys the merge commit with both parents and the first one env', async () => {
  const { service, calls, response, user } = setup([
    ready('d1', C1),
    ready('d2', C2),
  ]);
  await service.merge(
    PROJECT_ID,
    { firstDeploymentId: 'd1', secondDeploymentId: 'd2' },
    user,
    response,
  );
  assert.deepEqual(calls.merged, [[ROOT, C1, C2]]);
  assert.equal(calls.created[0].commit, 'f'.repeat(40));
  assert.equal(calls.created[0].parentDeploymentId, 'd1');
  assert.equal(calls.created[0].secondParentDeploymentId, 'd2');
  assert.deepEqual((calls.put[0] as any).body.env, {
    FROM_VAULT: '1',
    DEVVER_PREVIEW_ORIGIN_REGEX: `^https://[a-z0-9-]+--${PROJECT_ID}\\.preview\\.x\\.devver\\.app$`,
  });
  const origin = new RegExp(
    (calls.put[0] as any).body.env.DEVVER_PREVIEW_ORIGIN_REGEX,
  );
  assert.ok(origin.test(`https://abc-1--${PROJECT_ID}.preview.x.devver.app`));
  assert.ok(!origin.test('https://abc--other.preview.x.devver.app'));
  assert.ok(
    !origin.test(`https://abc--${PROJECT_ID}.preview.x.devver.app.evil.com`),
  );
});

test('amend swaps the nearest deployed ancestor of the same service to the new commit', async () => {
  const docs = [
    {
      ...ready('d1', C1),
      host: 'd1--p.preview',
      parentDeploymentId: 'd0',
      secondParentDeploymentId: null,
    },
    { ...ready('d9', C1), serviceName: 'api' },
  ];
  const { service, calls, response, user, written } = setup(
    docs,
    undefined,
    'd1',
  );
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C2,
      service: { name: 'web' },
      amend: true,
    } as never,
    user,
    response,
  );
  assert.deepEqual((calls.parentOf[0] as any).candidates, [
    { deploymentId: 'd1', commit: C1 },
  ]);
  assert.equal((calls.put[0] as any).id, 'd1');
  assert.equal(calls.created.length, 0);
  assert.equal((calls.amended[0] as any)[0], 'd1');
  assert.equal((calls.amended[0] as any)[1].commit, C2);
  assert.match(
    written[0],
    /"deploymentId":"d1".*"parentDeploymentId":"d0".*"amended":true/,
  );
});

test('a commit already deployed for the service, unchanged, creates nothing, amend or not', async () => {
  for (const amend of [false, true]) {
    const { service, calls, response, user } = setup([
      { ...ready('d1', C1), host: 'd1--p.preview' },
    ]);
    await assert.rejects(
      service.deploy(
        PROJECT_ID,
        {
          rootCommit: ROOT,
          commit: C1,
          service: { name: 'web' },
          env: { FROM_VAULT: '1' },
          amend,
        } as never,
        user,
        response,
      ),
      (e: any) =>
        e.status === 409 &&
        e.response.code === 'ALREADY_DEPLOYED' &&
        e.response.url === 'https://d1--p.preview',
    );
    assert.equal(calls.put.length, 0);
  }
});

test('a commit already deployed with another env is redeployed in place', async () => {
  const { service, calls, response, user, written } = setup([
    {
      ...ready('d1', C1),
      host: 'd1--p.preview',
      parentDeploymentId: 'd0',
      secondParentDeploymentId: null,
    },
  ]);
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C1,
      service: { name: 'web' },
      env: { API_URL: 'https://b' },
    } as never,
    user,
    response,
  );
  assert.equal((calls.put[0] as any).id, 'd1');
  assert.equal((calls.put[0] as any).body.env.API_URL, 'https://b');
  assert.equal(calls.created.length, 0);
  assert.equal((calls.amended[0] as any)[0], 'd1');
  assert.match(written[0], /"parentDeploymentId":"d0".*"amended":true/);
});

test('unchanged but with a reference, a deploy goes to the agent: the value may have changed', async () => {
  const { service, calls, response, user } = setup([
    { ...ready('d1', C1), host: 'd1--p.preview' },
  ]);
  const env = { SELF: '${web.url}' };
  (service as any).vault = { read: async () => env, write: async () => {} };
  await service.deploy(
    PROJECT_ID,
    { rootCommit: ROOT, commit: C1, service: { name: 'web' }, env } as never,
    user,
    response,
  );
  assert.equal((calls.put[0] as any).id, 'd1');
  assert.equal((calls.put[0] as any).body.env.SELF, 'https://d1--p.preview');
});

test('the same commit on another service is a new deployment', async () => {
  const { service, calls, response, user } = setup([
    { ...ready('d1', C1), serviceName: 'api' },
  ]);
  await service.deploy(
    PROJECT_ID,
    { rootCommit: ROOT, commit: C1, service: { name: 'web' } } as never,
    user,
    response,
  );
  assert.equal(calls.created.length, 1);
});

test('amend with no deployed ancestor is an ordinary new deployment', async () => {
  const { service, calls, response, user } = setup([], undefined, null);
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C1,
      service: { name: 'web' },
      amend: true,
    } as never,
    user,
    response,
  );
  assert.equal(calls.created.length, 1);
  assert.equal(calls.amended.length, 0);
});

test('a failed amend leaves the deployment on its old commit', async () => {
  const stream = sse(['failed', { code: 'BUILD_FAILED', message: 'x' }]);
  const { service, calls, response, user } = setup(
    [{ ...ready('d1', C1), host: 'h' }],
    stream,
    'd1',
  );
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C2,
      service: { name: 'web' },
      amend: true,
    } as never,
    user,
    response,
  );
  assert.equal(
    calls.amended.length + calls.marked.length + calls.created.length,
    0,
  );
});

test('the agent never receives the nulls Mongo stores for unset service fields', async () => {
  const stored = { root: null, install: null, build: null, start: 'node .' };
  const { service, calls, response, user } = setup([
    { ...ready('d1', C1), service: stored },
    ready('d2', C2),
  ]);
  await service.merge(
    PROJECT_ID,
    { firstDeploymentId: 'd1', secondDeploymentId: 'd2' },
    user,
    response,
  );
  assert.deepEqual((calls.put[0] as any).body.service, { start: 'node .' });
});

test('another branch on the same commit gets its own deployment', async () => {
  const { service, calls, response, user } = setup([
    { ...ready('d1', C1), branch: 'main' },
  ]);
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C1,
      branch: 'feat/x',
      service: { name: 'web' },
      env: { FROM_VAULT: '1' },
    } as never,
    user,
    response,
  );
  assert.equal(calls.created.length, 1);
  assert.equal(calls.created[0].branch, 'feat/x');
});

test('reconcile gives each branch URL to the latest ready deployment of its branch and service', async () => {
  const at = (iso: string) => new Date(iso);
  const docs = [
    { ...ready('old', C1), branch: 'main', deployedAt: at('2026-01-01') },
    { ...ready('new', C2), branch: 'main', deployedAt: at('2026-01-02') },
    {
      ...ready('api', C1),
      serviceName: 'api',
      branch: 'main',
      deployedAt: at('2026-01-01'),
    },
    {
      ...ready('feat', C1),
      branch: 'feat/Login',
      deployedAt: at('2026-01-01'),
    },
    { ...ready('nobranch', C2), deployedAt: at('2026-01-03') },
  ];
  const { service } = setup(docs);
  const host = (h: string) => `${h}--${PROJECT_ID}.preview.x.devver.app`;
  const items = [
    ...(await service.listDesiredDeployments(PROJECT_ID, 'web')),
    ...(await service.listDesiredDeployments(PROJECT_ID, 'api')),
  ];
  assert.deepEqual(Object.fromEntries(items.map((i) => [i.id, i.aliases])), {
    old: [],
    new: [host('main--web')],
    api: [host('main--api')],
    feat: [host('feat-login--web')],
    nobranch: [],
  });
  // Same env as a deploy, or the agent would restart every deployment on reconcile.
  assert.ok(items.every((i) => i.env?.DEVVER_PREVIEW_ORIGIN_REGEX));
});

test('an older deployment of the branch, redeployed unchanged, takes the branch URL back', async () => {
  const at = (iso: string) => new Date(iso);
  const docs = [
    {
      ...ready('old', C1),
      host: 'old--p.preview',
      branch: 'main',
      deployedAt: at('2026-01-01'),
    },
    { ...ready('new', C2), branch: 'main', deployedAt: at('2026-01-02') },
  ];
  const deployOld = (s: ReturnType<typeof setup>) =>
    s.service.deploy(
      PROJECT_ID,
      {
        rootCommit: ROOT,
        commit: C1,
        branch: 'main',
        service: { name: 'web' },
        env: { FROM_VAULT: '1' },
      } as never,
      s.user,
      s.response,
    );
  const rollback = setup(docs);
  await deployOld(rollback);
  const url = `main--web--${PROJECT_ID}.preview.x.devver.app`;
  assert.equal((rollback.calls.put[0] as any).id, 'old');
  assert.deepEqual((rollback.calls.put[0] as any).body.aliases, [url]);
  assert.equal(rollback.calls.created.length, 0);
  assert.equal((rollback.calls.amended[0] as any)[0], 'old');

  // Once it holds the URL again, the same deploy is a 409.
  const again = setup([docs[0], { ...docs[1], deployedAt: at('2025-12-31') }]);
  await assert.rejects(deployOld(again), /already deployed/);
  assert.equal(again.calls.put.length, 0);
});

test('the list marks the deployment each branch URL serves', async () => {
  const at = (iso: string) => new Date(iso);
  const s = setup([
    {
      ...ready('old', C1),
      branch: 'main',
      host: 'h',
      deployedAt: at('2026-01-01'),
    },
    {
      ...ready('new', C2),
      branch: 'main',
      host: 'h',
      deployedAt: at('2026-01-02'),
    },
  ]);
  (s.service as any).deployAgentRequests.listDeployments = async () => [];
  (s.service as any).deployAgentMapper = new DeployAgentMapper({
    get: () => ({ GIT_SSH_HOST: 'g' }),
  } as never);
  const list = await s.service.listDeployments(PROJECT_ID, s.user);
  assert.deepEqual(
    list.map((d) => [d.deploymentId, d.branchUrl]),
    [
      ['old', null],
      ['new', `https://main--web--${PROJECT_ID}.preview.x.devver.app`],
    ],
  );
});

test('a deploy asks the agent for its branch URL and announces it', async () => {
  const { service, calls, response, user, written } = setup([]);
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C1,
      branch: 'main',
      service: { name: 'web' },
    } as never,
    user,
    response,
  );
  const url = `main--web--${PROJECT_ID}.preview.x.devver.app`;
  assert.deepEqual((calls.put[0] as any).body.aliases, [url]);
  assert.match(
    written[0],
    new RegExp(`"branchUrl":"https://${url.replace(/\./g, '\\.')}"`),
  );
});

test('the first deploy of a service creates it, and asks to retry until its pod runs', async () => {
  const { service, calls, response, user, written } = setup(
    [],
    new ServiceUnavailableException({ code: 'AGENT_UNREACHABLE' }),
  );
  await assert.rejects(
    service.deploy(
      PROJECT_ID,
      { rootCommit: ROOT, commit: C1, service: { name: 'worker' } } as never,
      user,
      response,
    ),
    (e: any) =>
      e.status === 503 &&
      e.response.code === 'SERVICE_NOT_READY' &&
      e.response.service === 'worker',
  );
  assert.deepEqual(calls.ensured, ['worker']);
  assert.equal(calls.created.length + written.length, 0);
});

test('each deployment goes to the pod of its service, at a host naming it', async () => {
  const { service, calls, response, user } = setup([]);
  await service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C1,
      service: { name: 'worker', start: 'node w.js' },
    } as never,
    user,
    response,
  );
  const [put] = calls.put as any[];
  assert.equal(put.service, 'worker');
  assert.deepEqual(put.body.service, { start: 'node w.js' });
  assert.equal(
    put.body.host,
    `${put.id.slice(0, 13)}--worker--${PROJECT_ID}.preview.x.devver.app`,
  );
  assert.equal(calls.created[0].serviceName, 'worker');
});

test('a service whose pod is down only degrades its own deployments', async () => {
  const s = setup([
    { ...ready('w', C1), host: 'w' },
    { ...ready('a', C1), host: 'a', serviceName: 'api' },
  ]);
  (s.service as any).deployAgentRequests.listDeployments = async (
    _: string,
    name: string,
  ) => {
    if (name === 'api') throw new ServiceUnavailableException();
    return [{ id: 'w', status: 'running' }];
  };
  (s.service as any).deployAgentMapper = new DeployAgentMapper({
    get: () => ({ GIT_SSH_HOST: 'g' }),
  } as never);
  const list = await s.service.listDeployments(PROJECT_ID, s.user);
  assert.deepEqual(
    list.map((d) => [d.service, d.status]),
    [
      ['web', 'ready'],
      ['api', 'degraded'],
    ],
  );
});

const branchDocs = () => [
  {
    ...ready('old', C1),
    projectId: PROJECT_ID,
    host: 'old--p.preview',
    branch: 'main',
    deployedAt: new Date('2026-01-01'),
  },
  {
    ...ready('new', C2),
    projectId: PROJECT_ID,
    host: 'new--p.preview',
    branch: 'main',
    deployedAt: new Date('2026-01-02'),
  },
];
const MAIN_URL = `main--web--${PROJECT_ID}.preview.x.devver.app`;

test('removing the deployment a branch URL serves gives the URL to the previous one', async () => {
  const s = setup(branchDocs());
  await s.service.removeDeployment(PROJECT_ID, 'new', s.user);
  await new Promise(setImmediate);
  assert.deepEqual(s.calls.removed, ['new']);
  assert.equal((s.calls.put[0] as any).id, 'old');
  assert.deepEqual((s.calls.put[0] as any).body.aliases, [MAIN_URL]);

  const other = setup(branchDocs());
  await other.service.removeDeployment(PROJECT_ID, 'old', other.user);
  await new Promise(setImmediate);
  assert.equal(other.calls.put.length, 0);
});

test('a stop is remembered, a start sends the deployment again', async () => {
  const s = setup(branchDocs());
  await s.service.control(PROJECT_ID, 'new', 'stop', s.user);
  assert.deepEqual(s.calls.controlled, [['web', 'new', 'stop']]);
  assert.deepEqual(s.calls.stopped, [['new', true]]);

  const [old, latest] = branchDocs();
  const stopped = setup([old, { ...latest, stopped: true }]);
  const items = await stopped.service.listDesiredDeployments(PROJECT_ID, 'web');
  assert.deepEqual(
    items.map((i) => [i.id, i.stopped]),
    [
      ['new', true],
      ['old', false],
    ],
  );
  await stopped.service.control(PROJECT_ID, 'new', 'restart', stopped.user);
  assert.equal(stopped.calls.controlled.length, 0);
  assert.deepEqual((stopped.calls.put[0] as any).body.aliases, [MAIN_URL]);
  assert.deepEqual(stopped.calls.stopped, [['new', false]]);

  const broken = setup(
    branchDocs(),
    sse(['failed', { code: 'START_FAILED', message: 'x' }]),
  );
  await assert.rejects(
    broken.service.control(PROJECT_ID, 'new', 'start', broken.user),
    (e: any) => e.status === 422 && e.response.code === 'START_FAILED',
  );
  assert.equal(broken.calls.stopped.length, 0);
});

test('amend never replaces the deployment of another branch', async () => {
  const s = setup([{ ...ready('m', C1), branch: 'main' }], undefined, null);
  await s.service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C2,
      branch: 'feat/x',
      service: { name: 'web' },
      amend: true,
    } as never,
    s.user,
    s.response,
  );
  assert.deepEqual((s.calls.parentOf[0] as any).candidates, []);
  assert.equal(s.calls.created.length, 1);
});

test('a worker has no URL', async () => {
  const s = setup([]);
  await s.service.deploy(
    PROJECT_ID,
    {
      rootCommit: ROOT,
      commit: C1,
      branch: 'main',
      service: { name: 'jobs', worker: true },
    } as never,
    s.user,
    s.response,
  );
  // Never routed: it tells which deployment is the branch's current one.
  assert.equal((s.calls.put[0] as any).body.aliases.length, 1);
  assert.equal((s.calls.put[0] as any).body.service.worker, true);
  assert.match(s.written[0], /"url":null,"branchUrl":null/);
});

test('the env is stored before the deploy, and dropped when it fails', async () => {
  const deployed = async (stream?: Parameters<typeof setup>[1]) => {
    const s = setup([], stream);
    await s.service.deploy(
      PROJECT_ID,
      { rootCommit: ROOT, commit: C1, service: { name: 'web' } } as never,
      s.user,
      s.response,
    );
    return s.calls.env;
  };
  assert.deepEqual(await deployed(), ['write']);
  assert.deepEqual(
    await deployed(sse(['failed', { code: 'BUILD_FAILED', message: 'x' }])),
    ['write', 'delete'],
  );
});

test('a deploy whose backend stopped is settled from what the agent runs', async () => {
  const preparing = (id: string, service: string, minutes: number) => ({
    ...ready(id, C1),
    projectId: PROJECT_ID,
    host: id,
    status: 'preparing',
    serviceName: service,
    createdAt: new Date(Date.now() - minutes * 60_000),
  });
  const docs = [
    preparing('finished', 'web', 5),
    preparing('running', 'web', 5),
    preparing('dead', 'web', 90),
    preparing('unknown', 'down', 90),
  ];
  const s = setup(docs);
  const items = await s.service.listDesiredDeployments(PROJECT_ID, 'web');
  assert.ok(items.length === 3 && items.every((i) => i.preparing));

  (s.service as any).deployAgentRequests.listDeployments = async (
    _: string,
    name: string,
  ) => {
    if (name === 'down') throw new ServiceUnavailableException();
    return [
      {
        id: 'finished',
        status: 'running',
        startedAt: new Date().toISOString(),
      },
    ];
  };
  (s.service as any).deployAgentMapper = new DeployAgentMapper({
    get: () => ({ GIT_SSH_HOST: 'g' }),
  } as never);
  const list = await s.service.listDeployments(PROJECT_ID, s.user);
  assert.deepEqual(
    list.map((d) => [d.deploymentId, d.status]),
    [
      ['finished', 'ready'],
      ['running', 'preparing'],
      ['dead', 'failed'],
      ['unknown', 'preparing'],
    ],
  );
  assert.equal(s.calls.marked.length, 2);
});

test('each deploy is recorded with its phases, and is visible while it runs', async () => {
  const seen: string[] = [];
  const run = async (stream: ReturnType<typeof sse>) => {
    const s = setup([], stream);
    const activity = (s.service as any).activity as DeployActivityService;
    activity.changes.subscribe((id) =>
      seen.push(activity.inProgress(id)[0]?.stage ?? 'ended'),
    );
    await s.service.deploy(
      PROJECT_ID,
      { rootCommit: ROOT, commit: C1, service: { name: 'web' } } as never,
      s.user,
      s.response,
    );
    return s.calls.runs;
  };
  const [good] = await run(
    sse(
      ['phase', { phase: 'checkout', durationMs: 5 }],
      ['phase', { phase: 'install', durationMs: 70 }],
      ['done', {}],
    ),
  );
  assert.equal(good.succeeded, true);
  assert.deepEqual(good.phases, { checkout: 5, install: 70 });
  assert.deepEqual(seen, ['checkout', 'build', 'ended']);
  const [bad] = await run(
    sse(
      ['phase', { phase: 'checkout', durationMs: 5 }],
      ['failed', { code: 'INSTALL_FAILED', message: 'x' }],
    ),
  );
  assert.deepEqual(
    [bad.succeeded, bad.stage, bad.code],
    [false, 'install', 'INSTALL_FAILED'],
  );
});
