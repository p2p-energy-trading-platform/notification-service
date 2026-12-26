import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { ZodError } from 'zod';

import {
  type PushTokenInput,
  registerPushToken,
  unregisterPushToken,
} from '../../src/features/devices/push-tokens.js';
import { BUYER, SELLER } from '../fixtures/events.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

let pg: TestPostgres;

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await pg.sql`TRUNCATE push_tokens CASCADE`;
});

const phone = (overrides: Partial<PushTokenInput> = {}): PushTokenInput => ({
  installationId: 'install-1',
  expoToken: 'ExponentPushToken[aaa]',
  platform: 'ios',
  appVersion: '1.0.0',
  deviceName: "Aisha's iPhone",
  ...overrides,
});

async function rows() {
  return pg.sql`
    SELECT user_id AS "userId", installation_id AS "installationId", expo_token AS "expoToken",
           platform, app_version AS "appVersion", device_name AS "deviceName",
           is_active AS "isActive", last_seen_at AS "lastSeenAt", deactivated_at AS "deactivatedAt"
    FROM push_tokens
    ORDER BY installation_id
  `;
}

describe('registerPushToken', () => {
  it('saves a new phone as active', async () => {
    await registerPushToken(pg.sql, SELLER, phone());

    expect(await rows()).toEqual([
      expect.objectContaining({
        userId: SELLER,
        installationId: 'install-1',
        expoToken: 'ExponentPushToken[aaa]',
        platform: 'ios',
        appVersion: '1.0.0',
        deviceName: "Aisha's iPhone",
        isActive: true,
        deactivatedAt: null,
      }),
    ]);
  });

  it('updates the same installation instead of adding a row', async () => {
    await registerPushToken(pg.sql, SELLER, phone());
    const [before] = await rows();

    await registerPushToken(
      pg.sql,
      SELLER,
      phone({ expoToken: 'ExponentPushToken[bbb]', appVersion: '1.1.0' }),
    );

    const after = await rows();
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ expoToken: 'ExponentPushToken[bbb]', appVersion: '1.1.0' });
    expect(after[0]?.lastSeenAt.getTime()).toBeGreaterThan(before?.lastSeenAt.getTime());
  });

  it('moves the phone to the user who logs in next', async () => {
    await registerPushToken(pg.sql, SELLER, phone());
    await registerPushToken(pg.sql, BUYER, phone({ deviceName: "Ravi's iPhone" }));

    expect(await rows()).toEqual([
      expect.objectContaining({ userId: BUYER, deviceName: "Ravi's iPhone", isActive: true }),
    ]);
  });

  it('turns a logged-out phone back on at the next login', async () => {
    await registerPushToken(pg.sql, SELLER, phone());
    await unregisterPushToken(pg.sql, SELLER, 'install-1');

    await registerPushToken(pg.sql, SELLER, phone());

    expect(await rows()).toEqual([
      expect.objectContaining({ isActive: true, deactivatedAt: null }),
    ]);
  });

  it('drops an old installation that had the same Expo token', async () => {
    await registerPushToken(pg.sql, SELLER, phone({ installationId: 'old-install' }));

    await registerPushToken(pg.sql, SELLER, phone({ installationId: 'new-install' }));

    expect(await rows()).toEqual([expect.objectContaining({ installationId: 'new-install' })]);
  });

  it('stores empty optional fields as null', async () => {
    await registerPushToken(pg.sql, SELLER, phone({ appVersion: '', deviceName: '  ' }));

    expect(await rows()).toEqual([expect.objectContaining({ appVersion: null, deviceName: null })]);
  });

  it.each([
    ['an empty installation id', { installationId: '' }],
    ['a token that is not from Expo', { expoToken: 'fcm-token-123' }],
    ['an unknown platform', { platform: 'windows' as 'ios' }],
  ])('rejects %s', async (_, overrides) => {
    await expect(registerPushToken(pg.sql, SELLER, phone(overrides))).rejects.toBeInstanceOf(
      ZodError,
    );
    expect(await rows()).toEqual([]);
  });
});

describe('unregisterPushToken', () => {
  it('turns the phone off but keeps the row', async () => {
    await registerPushToken(pg.sql, SELLER, phone());

    await unregisterPushToken(pg.sql, SELLER, 'install-1');

    const [row] = await rows();
    expect(row).toMatchObject({ isActive: false });
    expect(row?.deactivatedAt).toBeInstanceOf(Date);
  });

  it('does not turn off a phone that now belongs to another user', async () => {
    await registerPushToken(pg.sql, SELLER, phone());
    await registerPushToken(pg.sql, BUYER, phone());

    await unregisterPushToken(pg.sql, SELLER, 'install-1'); // a late logout from the old user

    expect(await rows()).toEqual([expect.objectContaining({ userId: BUYER, isActive: true })]);
  });

  it('does nothing for an unknown phone', async () => {
    await expect(unregisterPushToken(pg.sql, SELLER, 'missing')).resolves.toBeUndefined();
  });
});
