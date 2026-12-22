import { type Client, Code, ConnectError, createClient } from '@connectrpc/connect';
import { createGrpcTransport } from '@connectrpc/connect-node';
import { NotificationService } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createUnsubscribeTokens } from '../../src/features/unsubscribe/token.js';
import { createGrpcServer, type GrpcServer } from '../../src/transport/grpc/server.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { BUYER, SELLER } from '../fixtures/events.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;
const DAY = 24 * 60 * 60 * 1_000;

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
      throw new Error('Redis is not used to unsubscribe');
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
  await pg.sql`TRUNCATE notification_preferences`;
});

const tokenFor = (category: 'trading' | 'security' | 'market_alerts', userId = SELLER) =>
  testUnsubscribeTokens().create({ userId, category });

async function preferences() {
  return pg.sql`
    SELECT user_id AS "userId", category, channel, enabled
    FROM notification_preferences
    ORDER BY user_id, category
  `;
}

async function codeOf(call: Promise<unknown>): Promise<Code | undefined> {
  return call.then(
    () => undefined,
    (error: unknown) => ConnectError.from(error).code,
  );
}

describe('UnsubscribeByToken (real PostgreSQL)', () => {
  it('turns email off for that user and category only, and returns the category', async () => {
    await expect(client.unsubscribeByToken({ token: tokenFor('trading') })).resolves.toMatchObject({
      category: 'trading',
    });

    expect(await preferences()).toEqual([
      { userId: SELLER, category: 'trading', channel: 'email', enabled: false },
    ]);
  });

  it('gives the same result when clicked twice', async () => {
    const token = tokenFor('trading');

    await client.unsubscribeByToken({ token });
    await expect(client.unsubscribeByToken({ token })).resolves.toMatchObject({
      category: 'trading',
    });

    expect(await preferences()).toHaveLength(1);
  });

  it('turns email off again after the user turned it back on', async () => {
    await pg.sql`
      INSERT INTO notification_preferences (user_id, category, channel, enabled)
      VALUES (${SELLER}, 'trading', 'email', true)
    `;

    await client.unsubscribeByToken({ token: tokenFor('trading') });

    expect(await preferences()).toMatchObject([{ enabled: false }]);
  });

  it('leaves other users and categories alone', async () => {
    await client.unsubscribeByToken({ token: tokenFor('market_alerts', BUYER) });

    expect(await preferences()).toEqual([
      { userId: BUYER, category: 'market_alerts', channel: 'email', enabled: false },
    ]);
  });

  it('refuses security emails and changes nothing', async () => {
    expect(await codeOf(client.unsubscribeByToken({ token: tokenFor('security') }))).toBe(
      Code.PermissionDenied,
    );
    expect(await preferences()).toEqual([]);
  });

  it.each(['', 'not-a-token', `${tokenFor('trading')}x`])(
    'rejects an invalid token %j and changes nothing',
    async (token) => {
      expect(await codeOf(client.unsubscribeByToken({ token }))).toBe(Code.InvalidArgument);
      expect(await preferences()).toEqual([]);
    },
  );

  it('rejects an expired token with its own code', async () => {
    const config = testConfig();
    const old = createUnsubscribeTokens({
      keyId: config.UNSUBSCRIBE_TOKEN_KEY_ID,
      secrets: config.UNSUBSCRIBE_TOKEN_SECRETS,
      now: () => Date.now() - 61 * DAY,
    }).create({ userId: SELLER, category: 'trading' });

    expect(await codeOf(client.unsubscribeByToken({ token: old }))).toBe(Code.FailedPrecondition);
    expect(await preferences()).toEqual([]);
  });

  it('needs no user header from the gateway', async () => {
    // The other RPCs reject calls without x-gridx-user-id; this one is public.
    await expect(client.unsubscribeByToken({ token: tokenFor('trading') })).resolves.toBeDefined();
  });
});
