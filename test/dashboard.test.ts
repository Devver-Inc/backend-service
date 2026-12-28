import assert from 'node:assert/strict';
import { test } from 'node:test';
import { changedFields } from '../src/dashboard/dashboard.service';
import { incidentsOf } from '../src/dashboard/history-view';
import type { LiveMetrics } from '../src/dashboard/live-metrics.service';
import { liveView } from '../src/dashboard/live-view';
import { ServiceIndex } from '../src/dashboard/metric-queries';
import { availabilityOf } from '../src/dashboard/usage-rollup.service';
import { Size } from '../src/projects/project.types';
import { SERVICE_SIZES } from '../src/projects/sizes';

const ID = '0123456789abcdef01234567';
const MI = 1024 ** 2;
const OLD = new Date(0);

const service = (name: string, image: string | null = null) =>
  ({
    projectId: ID,
    name,
    image,
    size: Size.S,
    createdAt: OLD,
    updatedAt: OLD,
  }) as never;

const deployment = (deploymentId: string, more: object = {}) =>
  ({
    deploymentId,
    projectId: ID,
    serviceName: 'web',
    branch: 'main',
    stopped: false,
    deployedAt: OLD,
    createdAt: OLD,
    ...more,
  }) as never;

const metrics = (
  services: Record<string, object>,
  deployments: Record<string, object> = {},
): LiveMetrics => ({
  services: new Map(
    Object.entries(services).map(([name, value]) => [`${ID}/${name}`, value]),
  ),
  deployments: new Map(Object.entries(deployments)),
  podsReported: true,
});

test('availability: a stop is not downtime, a silent service is, a Prometheus outage is not', () => {
  const all = { up: 120, seen: 120, stopped: 0, observed: 120 };
  const of = (samples: Partial<typeof all>, known = true) => {
    const { upMinutes, expectedMinutes } = availabilityOf(
      { ...all, ...samples },
      known,
    );
    return [upMinutes, expectedMinutes];
  };
  assert.deepEqual(of({}), [60, 60]);
  assert.deepEqual(of({ up: 60 }), [30, 60]);
  assert.deepEqual(of({ up: 60, seen: 60, stopped: 60 }), [30, 30]);
  assert.deepEqual(of({ up: 60, seen: 60 }), [30, 60]);
  assert.deepEqual(of({ up: 0, seen: 0 }), [0, 60]);
  // Created during the hour.
  assert.deepEqual(of({ up: 60, seen: 60 }, false), [30, 30]);
  assert.deepEqual(of({ up: 60, seen: 60, observed: 60 }), [30, 30]);
  assert.deepEqual(of({ up: 118, seen: 118 }), [59, 59]);
});

test('samples find their service by pod or by Traefik service', () => {
  const index = new ServiceIndex([
    { projectId: ID, name: 'api', image: null },
    { projectId: ID, name: 'api-v2', image: null },
    { projectId: ID, name: 'db', image: 'postgres' },
  ]);
  const pod = (name: string) => index.find({ namespace: `p-${ID}`, pod: name });
  assert.equal(pod('agent-api-0'), `${ID}/api`);
  assert.equal(pod('db-0'), `${ID}/db`);
  assert.equal(pod('deploy-agent-0'), undefined);
  assert.equal(
    index.find({ service: `p-${ID}-agent-api-v2-80@kubernetescrd` }),
    `${ID}/api-v2`,
  );
});

test('states: main speaks for its service, and one service down is the project down', () => {
  const services = [service('web'), service('db', 'postgres')];
  const ready = [
    deployment('main1'),
    deployment('old', { branch: 'feat', stopped: true }),
  ];
  const live = metrics(
    { web: { agentMemory: 1 }, db: { ready: 1 } },
    { main1: { up: 1 } },
  );
  const view = liveView(Size.S, services, ready, live);
  assert.equal(view.state, 'up');
  assert.deepEqual(
    view.deployments.map((d) => d.state),
    ['up', 'stopped'],
  );

  live.deployments.set('main1', { up: 0 });
  const down = liveView(Size.S, services, ready, live);
  assert.equal(down.state, 'down');
  assert.deepEqual(
    down.alerts.map((a) => [a.code, a.service]),
    [['SERVICE_DOWN', 'web']],
  );

  const noPods = { ...live, podsReported: false };
  assert.equal(
    liveView(Size.S, [service('db', 'postgres')], [], noPods).state,
    'unknown',
  );

  const blind = liveView(Size.S, services, ready, undefined);
  assert.equal(blind.state, 'unknown');
  assert.equal(blind.usage.used.memoryMi, null);
  assert.deepEqual(blind.alerts, []);
  assert.equal(liveView(Size.S, [], [], live).state, 'empty');
});

test('usage leaves our agent out, and memory held by old deployments is reported', () => {
  const size = SERVICE_SIZES[Size.S].memoryMi;
  const view = liveView(
    Size.S,
    [service('web')],
    [deployment('new', { deployedAt: new Date(1) }), deployment('old')],
    metrics(
      { web: { memory: (size + 50) * MI, agentMemory: 50 * MI } },
      {
        new: { up: 1, memory: (size - 200) * MI },
        old: { up: 1, memory: 200 * MI },
      },
    ),
  );
  assert.equal(view.services[0].used.memoryMi, size);
  assert.deepEqual(
    view.deployments.map((d) => d.current),
    [true, false],
  );
  assert.deepEqual(
    view.alerts.map((a) => [a.code, a.value]),
    [
      ['MEMORY_HIGH', 1],
      ['OLD_DEPLOYMENTS', 200],
    ],
  );
  assert.deepEqual(view.alerts[1].deploymentIds, ['old']);
});

test('a code service close to the limit of its temporary disk is reported', () => {
  const alerts = (diskGi: number) =>
    liveView(
      Size.S,
      [service('web')],
      [deployment('main1')],
      metrics({ web: { disk: diskGi * 1024 * MI } }, { main1: { up: 1 } }),
    ).alerts.map((a) => [a.code, a.value]);
  assert.deepEqual(alerts(8), []);
  assert.deepEqual(alerts(9), [['DISK_HIGH', 0.9]]);
});

test('hours down in a row are one incident', () => {
  const at = (hour: number) => new Date(hour * 3600_000);
  const down = (service: string, hour: number, minutes: number) => ({
    service,
    hour: at(hour),
    upMinutes: 60 - minutes,
    expectedMinutes: 60,
  });
  assert.deepEqual(
    incidentsOf([down('web', 9, 5), down('web', 8, 60), down('web', 3, 1)]),
    [
      { service: 'web', from: at(8), to: at(10), downMinutes: 65 },
      { service: 'web', from: at(3), to: at(4), downMinutes: 1 },
    ],
  );
});

test('the stream sends the fields that changed only', () => {
  const live = {
    ...liveView(Size.S, [service('web')], [], undefined),
    deploying: [],
    recentDeploys: [],
  };
  assert.deepEqual(Object.keys(changedFields({}, live)), Object.keys(live));
  assert.deepEqual(changedFields(live, structuredClone(live)), {});
  assert.deepEqual(changedFields(live, { ...live, state: 'up' }), {
    state: 'up',
  });
});
