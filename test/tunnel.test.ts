// Run: npm test
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, Server } from 'node:http';
import {
  AddressInfo,
  connect,
  createServer as createTcpServer,
} from 'node:net';
import { after, before, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import {
  ForbiddenException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { WebSocket } from 'ws';
import { TunnelService } from 'src/projects/tunnel.service';

const PROJECT_ID = '6650a1b2c3d4e5f6a7b8c9d0';
const PATH = `/api/v1/projects/${PROJECT_ID}/services/db/tunnel`;

let api: Server;
let apiPort: number;
let close: () => void;

before(async () => {
  const echo = createTcpServer((socket) => socket.pipe(socket)).listen(0);
  await once(echo, 'listening');
  const echoPort = (echo.address() as AddressInfo).port;

  const logto = {
    extractBearerTokenFromHeaders: (headers: { authorization?: string }) => {
      const token = headers.authorization?.replace(/^Bearer /, '');
      if (!token) throw new UnauthorizedException();
      return token;
    },
    validateJwt: async (token: string) => {
      if (token === 'slow') await sleep(100);
      if (!['dev', 'viewer'].includes(token)) throw new UnauthorizedException();
      return { sub: token };
    },
    createAuthInfo: async ({ sub }: { sub: string }) => ({
      user: { id: sub },
      selectedOrganization: { id: 'org' },
      organizations: [],
      selectedOrganizationRoles: [],
    }),
  };
  const projects = {
    assertProjectAccess: async () => ({ _id: PROJECT_ID }),
  };
  const services = {
    tunnelPort: async (
      _: unknown,
      name: string,
      port: string | null,
      user: { id: string },
    ) => {
      if (user.id !== 'dev') throw new ForbiddenException('PUSH_NOT_ALLOWED');
      if (name !== 'db' || port) throw new NotFoundException();
      return 5432;
    },
  };
  class LocalTunnel extends TunnelService {
    protected target() {
      return { host: '127.0.0.1', port: echoPort };
    }
  }
  api = createServer();
  const tunnel = new LocalTunnel(
    { httpAdapter: { getHttpServer: () => api } } as never,
    logto as never,
    projects as never,
    services as never,
  );

  tunnel.onApplicationBootstrap();
  api.listen(0);
  await once(api, 'listening');
  apiPort = (api.address() as AddressInfo).port;
  close = () => {
    api.close();
    echo.close();
  };
});

after(() => close());

const open = (token?: string, path = PATH) =>
  new WebSocket(`ws://127.0.0.1:${apiPort}${path}`, {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });

const refusal = (ws: WebSocket) =>
  new Promise<number>((resolve) =>
    ws.on('unexpected-response', (_, res) => resolve(res.statusCode ?? 0)),
  );

test('a developer of the project reaches the service: bytes go both ways', async () => {
  const ws = open('dev');
  await once(ws, 'open');
  ws.send(Buffer.from('SELECT 1'));
  const [reply] = await once(ws, 'message');
  assert.equal(Buffer.from(reply as Buffer).toString(), 'SELECT 1');
  ws.close();
});

test('no token, a viewer, or another path: refused before any byte reaches the service', async () => {
  assert.equal(await refusal(open()), 401);
  assert.equal(await refusal(open('viewer')), 403);
  assert.equal(
    await refusal(open('dev', `/api/v1/projects/${PROJECT_ID}/tunnel`)),
    404,
  );
  assert.equal(await refusal(open('dev', `${PATH}?port=nope`)), 404);
});

test('a client that resets during the login, or sends a broken URL, does not stop the process', async () => {
  const upgrade = async (path: string) => {
    const socket = connect(apiPort, '127.0.0.1');
    socket.on('error', () => {});
    await once(socket, 'connect');
    socket.write(
      `GET ${path} HTTP/1.1\r\nHost: x\r\nAuthorization: Bearer slow\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n`,
    );
    await sleep(30);
    socket.resetAndDestroy();
  };
  await upgrade(PATH);
  await upgrade('//');
  await sleep(150);
  assert.equal(await refusal(open()), 401);
});

test('parallel tunnels stop at 10 per user, a closed one gives its place back', async () => {
  const all = Array.from({ length: 15 }, () => open('dev'));
  const results = await Promise.all(
    all.map((ws) =>
      Promise.race([once(ws, 'open').then(() => 101), refusal(ws)]),
    ),
  );
  assert.equal(results.filter((status) => status === 101).length, 10);
  assert.equal(results.filter((status) => status === 429).length, 5);
  const opened = all.filter((_, i) => results[i] === 101);
  opened.forEach((ws) => ws.close());
  await Promise.all(opened.map((ws) => once(ws, 'close')));
  await sleep(100);
  const again = open('dev');
  await once(again, 'open');
  again.close();
});
