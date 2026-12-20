import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

import { Code, ConnectError } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { AuthService } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/auth/v1/auth_pb';
import { afterEach, describe, expect, it } from 'vitest';

import { type AuthClient, createAuthClient } from '../../src/infrastructure/auth-client/client.js';

// Runs the real client against a local gRPC server.
const USER_ID = '0b9f3c1e-5d0a-4b57-9a58-3a3f1f1c2d10';

type GetUser = (request: { userId: string }) => Promise<{
  userId: string;
  email: string;
  name: string;
  status: string;
}>;

const cleanups: (() => unknown)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup();
  }
});

async function listen(
  getUser: GetUser,
  port = 0,
): Promise<{ port: number; stop(): Promise<void> }> {
  const server = http2.createServer(
    connectNodeAdapter({ routes: (router) => router.service(AuthService, { getUser }) }),
  );
  const sessions = new Set<http2.ServerHttp2Session>();
  server.on('session', (session) => sessions.add(session));

  await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));

  const stop = async () => {
    for (const session of sessions) session.destroy();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  };
  cleanups.push(stop);

  return { port: (server.address() as AddressInfo).port, stop };
}

function connect(port: number): AuthClient {
  const client = createAuthClient({ url: `http://127.0.0.1:${port}`, timeoutMs: 300 });
  cleanups.push(() => client.close());

  return client;
}

const findUser: GetUser = async ({ userId }) => ({
  userId,
  email: 'user@example.com',
  name: 'Test User',
  status: 'ACTIVE',
});

describe('auth client', () => {
  it('returns the email, name and status of the requested user', async () => {
    const requested: string[] = [];
    const { port } = await listen(async (request) => {
      requested.push(request.userId);
      return findUser(request);
    });

    await expect(connect(port).getUser(USER_ID)).resolves.toEqual({
      email: 'user@example.com',
      name: 'Test User',
      status: 'ACTIVE',
    });
    expect(requested).toEqual([USER_ID]);
  });

  it.each([
    [Code.NotFound, 'user_not_found', true],
    [Code.InvalidArgument, 'user_not_found', true],
    [Code.Internal, 'auth_unavailable', false],
    [Code.Unavailable, 'auth_unavailable', false],
    [Code.ResourceExhausted, 'auth_unavailable', false],
  ])('gRPC code %i gives %s (permanent: %s)', async (grpcCode, code, permanent) => {
    const { port } = await listen(async () => {
      throw new ConnectError('something is wrong', grpcCode);
    });

    await expect(connect(port).getUser(USER_ID)).rejects.toMatchObject({
      name: 'DeliveryError',
      code,
      permanent,
    });
  });

  it('retries when Auth Service does not answer in time', async () => {
    const { port } = await listen(() => new Promise<never>(() => {}));

    await expect(connect(port).getUser(USER_ID)).rejects.toMatchObject({
      code: 'auth_unavailable',
      permanent: false,
    });
  });

  it('works again after Auth Service was down', async () => {
    const first = await listen(findUser);
    const client = connect(first.port);
    await client.getUser(USER_ID);

    await first.stop();
    await expect(client.getUser(USER_ID)).rejects.toMatchObject({
      code: 'auth_unavailable',
      permanent: false,
    });

    await listen(findUser, first.port);
    await expect(client.getUser(USER_ID)).resolves.toMatchObject({ status: 'ACTIVE' });
  });
});
