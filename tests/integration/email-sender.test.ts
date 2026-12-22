import postgres from 'postgres';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { buildApp } from '../../src/app.js';
import { createEmailSender } from '../../src/delivery/channels/email.js';
import { DeliveryError } from '../../src/delivery/errors.js';
import type { ChannelSender, DeliveryJob } from '../../src/delivery/types.js';
import { createDeliveryWorker } from '../../src/delivery/worker.js';
import type { AuthUser } from '../../src/infrastructure/auth-client/client.js';
import type { EmailMessage, EmailProvider } from '../../src/infrastructure/email/provider.js';
import type { Component } from '../../src/roles.js';
import { testConfig, testUnsubscribeTokens } from '../fixtures/config.js';
import { SELLER } from '../fixtures/events.js';
import { samples } from '../fixtures/notification-samples.js';
import { startPostgres, type TestPostgres } from './support/containers.js';

const log = buildApp({ config: testConfig(), components: [], registerInfrastructure: false }).log;

const ACTIVE: AuthUser = { email: 'seller@example.com', name: 'Sam Seller', status: 'ACTIVE' };

let pg: TestPostgres;
const running: Component[] = [];

beforeAll(async () => {
  pg = await startPostgres();
});

afterAll(async () => {
  await pg?.sql.end();
  await pg?.container.stop();
});

afterEach(async () => {
  await Promise.all(running.splice(0).map((component) => component.stop()));
  await pg.sql`
    TRUNCATE notifications, email_suppressions, notification_settings, notification_preferences CASCADE
  `;
});

async function setEmail(category: string, enabled: boolean): Promise<void> {
  await pg.sql`
    INSERT INTO notification_preferences (user_id, category, channel, enabled)
    VALUES (${SELLER}, ${category}, 'email', ${enabled})
    ON CONFLICT (user_id, category, channel) DO UPDATE SET enabled = ${enabled}
  `;
}

async function seedNotification(category = 'trading'): Promise<string> {
  await setEmail(category, true);

  const [row] = await pg.sql<{ id: string }[]>`
    INSERT INTO notifications (user_id, type, category, title, body, data, source_event_id, dedupe_key, occurred_at)
    VALUES (${SELLER}, 'trade.sold', ${category}, 'Energy sold', 'body',
            ${pg.sql.json(samples['trade.sold'] as postgres.JSONValue)}, 'evt', gen_random_uuid()::text, now())
    RETURNING id
  `;

  return row!.id;
}

function job(notificationId: string): DeliveryJob {
  return {
    id: 'delivery-1',
    notificationId,
    userId: SELLER,
    channel: 'email',
    priority: 50,
    attempts: 1,
  };
}

function setup(user: AuthUser | (() => Promise<AuthUser>) = ACTIVE) {
  const sent: EmailMessage[] = [];
  const provider: EmailProvider = {
    send: vi.fn<EmailProvider['send']>(async (message) => {
      sent.push(message);
      return { messageId: 'mailtrap-1' };
    }),
  };
  const getUser = vi.fn<(userId: string) => Promise<AuthUser>>(
    typeof user === 'function' ? user : async () => user,
  );

  const sender = createEmailSender({
    db: () => pg.sql,
    auth: { getUser },
    provider,
    webAppUrl: 'https://app.gridx.example',
    companyAddress: '1 Test Street, Test City',
    unsubscribeTokens: testUnsubscribeTokens(),
    publicApiUrl: 'https://api.gridx.example',
  });

  return { sender, sent, getUser, provider };
}

describe('email sender (real PostgreSQL)', () => {
  it('sends the email with HTML, text and the delivery ID header', async () => {
    const id = await seedNotification();
    const { sender, sent, getUser } = setup();

    await expect(sender.send(job(id))).resolves.toEqual({ providerMessageId: 'mailtrap-1' });

    expect(getUser).toHaveBeenCalledWith(SELLER);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      to: { email: 'seller@example.com', name: 'Sam Seller' },
      subject: 'You sold 5 kWh on GridX',
      headers: { 'X-GridX-Delivery-Id': 'delivery-1' },
    });
    expect(sent[0]!.html).toContain('https://app.gridx.example/history/trades');
    expect(sent[0]!.text).toContain('You sold 5 kWh');
  });

  it('adds one-click unsubscribe headers and a footer link with a token for this user and category', async () => {
    const id = await seedNotification();
    const { sender, sent } = setup();

    await sender.send(job(id));

    const headers = sent[0]!.headers!;
    const link = /^<(.+)>$/.exec(headers['List-Unsubscribe']!)?.[1];
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    expect(link).toMatch(
      /^https:\/\/api\.gridx\.example\/api\/v1\/notifications\/unsubscribe\?token=/,
    );

    const token = new URL(link!).searchParams.get('token')!;
    expect(testUnsubscribeTokens().verify(token)).toEqual({ userId: SELLER, category: 'trading' });

    expect(sent[0]!.html).toContain(link!.replaceAll('&', '&amp;'));
    expect(sent[0]!.html).toContain('Unsubscribe from trading emails');
    expect(sent[0]!.text).toContain('Unsubscribe from trading emails');
  });

  it('gives security emails no unsubscribe headers and no footer link', async () => {
    const id = await seedNotification('security');
    const { sender, sent } = setup();

    await sender.send(job(id));

    expect(Object.keys(sent[0]!.headers!)).toEqual(['X-GridX-Delivery-Id']);
    expect(sent[0]!.html).not.toContain('/notifications/unsubscribe');
    expect(sent[0]!.text).not.toContain('Unsubscribe');
  });

  it('leaves out the name when the user has none', async () => {
    const id = await seedNotification();
    const { sender, sent } = setup({ ...ACTIVE, name: '' });

    await sender.send(job(id));

    expect(sent[0]!.to).toEqual({ email: 'seller@example.com' });
  });

  it("formats in the user's locale", async () => {
    const id = await seedNotification();
    await pg.sql`INSERT INTO notification_settings (user_id, locale) VALUES (${SELLER}, 'de-DE')`;
    const { sender, sent } = setup();

    await sender.send(job(id));

    expect(sent[0]!.text).toContain('0,25 AED/kWh');
  });

  it.each([
    ['DISABLED', 'trading', 'user_inactive'],
    ['SUSPENDED', 'trading', 'user_inactive'],
    ['PENDING', 'trading', 'email_unverified'],
  ])('skips a %s user for a %s email', async (status, category, skipReason) => {
    const id = await seedNotification(category);
    const { sender, provider } = setup({ ...ACTIVE, status });

    await expect(sender.send(job(id))).resolves.toEqual({ skipReason });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('skips without asking Auth Service when the user turned these emails off after the job was made', async () => {
    const id = await seedNotification();
    await setEmail('trading', false);
    const { sender, getUser, provider } = setup();

    await expect(sender.send(job(id))).resolves.toEqual({ skipReason: 'preference_off' });
    expect(getUser).not.toHaveBeenCalled();
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('still sends security emails when a preference row says off', async () => {
    const id = await seedNotification('security');
    await setEmail('security', false);
    const { sender, provider } = setup();

    await expect(sender.send(job(id))).resolves.toEqual({ providerMessageId: 'mailtrap-1' });
    expect(provider.send).toHaveBeenCalledOnce();
  });

  it('skips an address on the suppression list', async () => {
    const id = await seedNotification();
    await pg.sql`
      INSERT INTO email_suppressions (email_hash, reason)
      VALUES (encode(sha256('seller@example.com'), 'hex'), 'complaint')
    `;
    const { sender, provider } = setup({ ...ACTIVE, email: 'Seller@Example.com' });

    await expect(sender.send(job(id))).resolves.toEqual({ skipReason: 'email_suppressed' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('fails for good when the notification was deleted, without asking Auth Service', async () => {
    const { sender, getUser } = setup();

    await expect(sender.send(job('00000000-0000-4000-8000-000000000000'))).rejects.toMatchObject({
      code: 'notification_gone',
      permanent: true,
    });
    expect(getUser).not.toHaveBeenCalled();
  });

  it('fails for good when the stored data cannot be rendered', async () => {
    const id = await seedNotification();
    await pg.sql`UPDATE notifications SET data = '{}' WHERE id = ${id}`;
    const { sender } = setup();

    await expect(sender.send(job(id))).rejects.toMatchObject({
      code: 'render_failed',
      permanent: true,
    });
  });

  it('passes a temporary Auth Service error on, so the worker retries', async () => {
    const id = await seedNotification();
    const { sender, provider } = setup(async () => {
      throw new DeliveryError('Auth Service error (Unavailable)', {
        permanent: false,
        code: 'auth_unavailable',
      });
    });

    await expect(sender.send(job(id))).rejects.toMatchObject({ code: 'auth_unavailable' });
    expect(provider.send).not.toHaveBeenCalled();
  });

  it('still delivers in-app while Mailtrap is down, and retries the email', async () => {
    const id = await seedNotification();
    const [inAppJob, emailJob] = await pg.sql<{ id: string }[]>`
      INSERT INTO notification_deliveries (notification_id, user_id, channel, priority)
      VALUES (${id}, ${SELLER}, 'in_app', 50), (${id}, ${SELLER}, 'email', 50)
      RETURNING id
    `;

    const email = createEmailSender({
      db: () => pg.sql,
      auth: { getUser: async () => ACTIVE },
      provider: {
        send: async () => {
          throw new DeliveryError('Mailtrap error (503)', {
            permanent: false,
            code: 'email_unavailable',
          });
        },
      },
      webAppUrl: 'https://app.gridx.example',
      companyAddress: '1 Test Street, Test City',
      unsubscribeTokens: testUnsubscribeTokens(),
      publicApiUrl: 'https://api.gridx.example',
    });
    const inApp: ChannelSender = { channel: 'in_app', send: async () => ({}) };

    const worker = createDeliveryWorker({
      log,
      db: () => pg.sql,
      senders: [inApp, email],
      pollIntervalMs: 50,
    });
    running.push(worker);
    await worker.start();

    const status = async (jobId: string) =>
      (
        await pg.sql<{ status: string }[]>`
        SELECT status FROM notification_deliveries WHERE id = ${jobId}
      `
      )[0]!.status;

    await vi.waitFor(
      async () => {
        expect(await status(inAppJob!.id)).toBe('sent');
        expect(await status(emailJob!.id)).toBe('retrying');
      },
      { timeout: 10_000, interval: 50 },
    );
  });
});
