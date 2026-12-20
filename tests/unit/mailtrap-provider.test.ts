import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { inspect } from 'node:util';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { DeliveryError } from '../../src/delivery/errors.js';
import {
  createMailtrapClient,
  createMailtrapProvider,
} from '../../src/infrastructure/email/mailtrap-provider.js';
import { testConfig } from '../fixtures/config.js';

// Runs the real Mailtrap client against a local server.
const message = {
  to: { email: 'user@example.com', name: 'Test User' },
  subject: 'Energy sold',
  html: '<p>Hi</p>',
  text: 'Hi',
  headers: { 'X-GridX-Delivery-Id': 'delivery-1' },
};

let server: Server;
let reply: { status: number; body: unknown } | 'hang';
let request: { path: string | undefined; headers: IncomingHttpHeaders; body: unknown } | undefined;

beforeEach(async () => {
  reply = { status: 200, body: { success: true, message_ids: ['message-1'] } };
  request = undefined;

  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);

    request = {
      path: req.url,
      headers: req.headers,
      body: JSON.parse(Buffer.concat(chunks).toString()),
    };

    if (reply !== 'hang') {
      res.writeHead(reply.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(reply.body));
    }
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

interface ClientInternals {
  axios: {
    defaults: { timeout: number };
    interceptors: { request: { use(fn: (config: { url: string }) => unknown): void } };
  };
}

function provider() {
  const config = testConfig();
  const client = createMailtrapClient(config);
  const { axios } = client as unknown as ClientInternals;
  const { port } = server.address() as AddressInfo;

  axios.defaults.timeout = 200;
  axios.interceptors.request.use((options) => ({
    ...options,
    url: options.url.replace('https://sandbox.api.mailtrap.io', `http://127.0.0.1:${port}`),
  }));

  return createMailtrapProvider(config, client);
}

async function sendError(): Promise<DeliveryError> {
  const error: unknown = await provider()
    .send(message)
    .catch((reason: unknown) => reason);

  if (!(error instanceof DeliveryError)) {
    throw new Error('Expected a DeliveryError');
  }

  return error;
}

describe('Mailtrap provider', () => {
  it('sends HTML, text and headers to the sandbox inbox and returns the message ID', async () => {
    await expect(provider().send(message)).resolves.toEqual({ messageId: 'message-1' });

    expect(request?.path).toBe('/api/send/1');
    expect(request?.headers.authorization).toBe('Bearer test-key');
    expect(request?.body).toEqual({
      from: { email: 'noreply@gridx.example', name: 'GridX' },
      to: [{ email: 'user@example.com', name: 'Test User' }],
      subject: 'Energy sold',
      html: '<p>Hi</p>',
      text: 'Hi',
      headers: { 'X-GridX-Delivery-Id': 'delivery-1' },
    });
  });

  it.each([
    [400, 'email_rejected', true],
    [422, 'email_rejected', true],
    [401, 'email_unauthorized', false],
    [403, 'email_unauthorized', false],
    [429, 'email_rate_limited', false],
    [500, 'email_unavailable', false],
    [503, 'email_unavailable', false],
  ])('HTTP %i gives %s (permanent: %s)', async (status, code, permanent) => {
    reply = { status, body: { success: false, errors: ['something is wrong'] } };

    const error = await sendError();

    expect(error).toMatchObject({ code, permanent });
    expect(error.message).toContain('something is wrong');
  });

  it('retries after a timeout', async () => {
    reply = 'hang';

    expect(await sendError()).toMatchObject({ code: 'email_unavailable', permanent: false });
  });

  it('retries when Mailtrap cannot be reached', async () => {
    const closed = provider();
    await new Promise((resolve) => server.close(resolve));

    await expect(closed.send(message)).rejects.toMatchObject({
      code: 'email_unavailable',
      permanent: false,
    });
  });

  it('keeps the API key and the recipient out of errors', async () => {
    reply = { status: 422, body: { errors: ["'to' address user@example.com is invalid"] } };

    const details = inspect(await sendError(), { depth: 10, showHidden: true });

    expect(details).toContain('[recipient]');
    expect(details).not.toContain('user@example.com');
    expect(details).not.toContain('test-key');
  });
});
