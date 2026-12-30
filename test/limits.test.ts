// Run: npm test
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { firstValueFrom } from 'rxjs';
import { RateLimitGuard } from 'src/_utils/guards/rate-limit.guard';
import { retryOnConflict } from 'src/_shared/github/retry-on-conflict.function';
import { ArgoCdSseService } from 'src/argocd/argocd-sse.service';

test('a write refused by GitHub because of another one is sent again, other errors are not', async () => {
  let calls = 0;
  const failing = (status: number, times: number) => async () => {
    if (++calls <= times) throw Object.assign(new Error('x'), { status });
    return 'ok';
  };
  assert.equal(await retryOnConflict(failing(409, 2), 1), 'ok');
  assert.equal(calls, 3);
  calls = 0;
  await assert.rejects(retryOnConflict(failing(422, 9), 1));
  assert.equal(calls, 1);
  calls = 0;
  await assert.rejects(retryOnConflict(failing(409, 99), 1));
  assert.equal(calls, 6);
});

test('one address is limited, however it spells the URL, the others are not', () => {
  class CommentsController {}
  function createComment() {}
  const guard = new RateLimitGuard();
  const from = (ip: string, path = '/comments') =>
    guard.canActivate({
      getClass: () => CommentsController,
      getHandler: () => createComment,
      switchToHttp: () => ({ getRequest: () => ({ ip, path }) }),
    } as never);
  for (let i = 0; i < 60; i++) assert.ok(from('1.1.1.1'));
  assert.throws(() => from('1.1.1.1'), /TOO_MANY_REQUESTS/);
  assert.throws(() => from('1.1.1.1', '/Comments/'), /TOO_MANY_REQUESTS/);
  assert.ok(from('2.2.2.2'));
});

test('who joins a status stream later gets the current status at once', async () => {
  let polls = 0;
  const sse = new ArgoCdSseService(
    {
      getApplicationStatus: async (name: string) => (
        polls++,
        {
          metadata: { name },
          status: { health: { status: 'Healthy' }, sync: { status: 'Synced' } },
        }
      ),
    } as never,
    {
      getArgoAppName: async () => 'app',
      isAgentHealthy: async () => true,
    } as never,
    { manifests: async () => [{ name: 'db', manifest: 'db' }] } as never,
  );
  const watch = () => sse.watchStatusByProject('p', {} as never);
  const first = (await watch()).subscribe();
  await firstValueFrom(await watch());
  const event = await firstValueFrom(await watch());
  assert.equal((event.data as any).applications.length, 2);
  assert.equal(polls, 2);
  first.unsubscribe();
  assert.equal((sse as any).streams.size, 0);
});
