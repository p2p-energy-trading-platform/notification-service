import { type Client, Code, ConnectError, createClient } from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import {
  NotificationService,
  Platform,
} from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { USER_ID_HEADER } from '../../src/transport/grpc/caller.js';
import { createGrpcServer, type GrpcServer } from '../../src/transport/grpc/server.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { BUYER, SELLER } from '../fixtures/events.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

let pg: TestPostgres;
let server: GrpcServer;
let client: Client<typeof NotificationService>;

beforeAll(async () => {
  pg = await startPostgres();
  server = createGrpcServer({
    host: '127.0.0.1',
    port: 0,
    log,
    db: () => pg.sql,
    redis: () => {
      throw new Error('Redis is not used for push tokens');
    },
    publisher: { publish: async () => undefined },
    unsubscribeTokens: testUnsubscribeTokens(),
  });
  await server.start();
  client = createClient(
    NotificationService,
    createGrpcTransport({ baseUrl: `http://127.0.0.1:${server.port()}` }),
  );
});

afterAll(async () => {
  await server?.stop();
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await pg.sql`TRUNCATE push_tokens CASCADE`;
});

const as = (userId: string) => ({ headers: { [USER_ID_HEADER]: userId } });

const phone = {
  installationId: 'install-1',
  expoToken: 'ExponentPushToken[aaa]',
  platform: Platform.ANDROID,
  appVersion: '1.0.0',
  deviceName: 'Pixel 8',
};

async function rows() {
  return pg.sql`
    SELECT user_id AS "userId", installation_id AS "installationId", platform,
           device_name AS "deviceName", is_active AS "isActive"
    FROM push_tokens
  `;
}

async function grpcCode(call: Promise<unknown>): Promise<Code | undefined> {
  try {
    await call;
    return undefined;
  } catch (error) {
    return ConnectError.from(error).code;
  }
}

describe('RegisterPushToken', () => {
  it('saves the phone for the calling user', async () => {
    await expect(client.registerPushToken(phone, as(SELLER))).resolves.toBeDefined();

    expect(await rows()).toEqual([
      {
        userId: SELLER,
        installationId: 'install-1',
        platform: 'android',
        deviceName: 'Pixel 8',
        isActive: true,
      },
    ]);
  });

  it('moves the phone to the next user who logs in on it', async () => {
    await client.registerPushToken(phone, as(SELLER));
    await client.registerPushToken(phone, as(BUYER));

    expect(await rows()).toEqual([expect.objectContaining({ userId: BUYER, isActive: true })]);
  });

  it('needs the user id from the gateway', async () => {
    expect(await grpcCode(client.registerPushToken(phone))).toBe(Code.Unauthenticated);
  });

  it.each([
    ['a token that is not from Expo', { expoToken: 'hello' }],
    ['no platform', { platform: Platform.UNSPECIFIED }],
    ['no installation id', { installationId: '' }],
  ])('rejects %s', async (_, overrides) => {
    const code = await grpcCode(client.registerPushToken({ ...phone, ...overrides }, as(SELLER)));

    expect(code).toBe(Code.InvalidArgument);
    expect(await rows()).toEqual([]);
  });
});

describe('UnregisterPushToken', () => {
  it('turns the phone off', async () => {
    await client.registerPushToken(phone, as(SELLER));

    await client.unregisterPushToken({ installationId: 'install-1' }, as(SELLER));

    expect(await rows()).toEqual([expect.objectContaining({ isActive: false })]);
  });

  it("leaves another user's phone alone", async () => {
    await client.registerPushToken(phone, as(BUYER));

    await client.unregisterPushToken({ installationId: 'install-1' }, as(SELLER));

    expect(await rows()).toEqual([expect.objectContaining({ userId: BUYER, isActive: true })]);
  });

  it('rejects an empty installation id', async () => {
    const code = await grpcCode(client.unregisterPushToken({ installationId: ' ' }, as(SELLER)));

    expect(code).toBe(Code.InvalidArgument);
  });

  it('needs the user id from the gateway', async () => {
    expect(await grpcCode(client.unregisterPushToken({ installationId: 'install-1' }))).toBe(
      Code.Unauthenticated,
    );
  });
});
