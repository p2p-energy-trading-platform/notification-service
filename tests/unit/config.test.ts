import { describe, expect, it } from 'vitest';

import { ConfigError, parseConfig } from '../../src/config/parse.js';
import { testEnv } from '../fixtures/config.js';

const { NODE_ENV: _nodeEnv, LOG_LEVEL: _logLevel, ...requiredEnv } = testEnv;

function problemsFor(env: Record<string, string | undefined>): string[] {
  try {
    parseConfig({ ...requiredEnv, ...env });
  } catch (error) {
    if (error instanceof ConfigError) {
      return error.problems;
    }

    throw error;
  }

  throw new Error('Expected parseConfig to throw');
}

describe('parseConfig', () => {
  it('uses defaults when optional variables are missing', () => {
    expect(parseConfig({ ...requiredEnv })).toEqual({
      NODE_ENV: 'development',
      DATABASE_URL: 'postgres://test:test@localhost:5432/test',
      REDIS_URL: 'redis://localhost:6379',
      SERVICE_ROLES: ['api', 'consumer', 'worker'],
      KAFKA_BROKERS: ['localhost:9092'],
      KAFKA_CLIENT_ID: 'notification-service',
      KAFKA_GROUP_ID: 'notification-service',
      KAFKA_TRADE_EXECUTED_TOPIC: 'trade.executed',
      KAFKA_ORDER_ACCEPTED_TOPIC: 'order.accepted',
      KAFKA_ORDER_STATE_TOPIC: 'order.state',
      KAFKA_USER_EVENTS_TOPIC: 'realtime.user-events.v1',
      KAFKA_DLQ_TOPIC: 'notification.dlq.v1',
      HTTP_HOST: '0.0.0.0',
      HTTP_PORT: 3000,
      GRPC_HOST: '0.0.0.0',
      GRPC_PORT: 50051,
      AUTH_SERVICE_GRPC_URL: 'http://localhost:50051',
      MAILTRAP_API_KEY: 'test-key',
      MAILTRAP_FROM_EMAIL: 'noreply@gridx.example',
      MAILTRAP_FROM_NAME: 'GridX',
      MAILTRAP_SANDBOX: true,
      MAILTRAP_INBOX_ID: 1,
      EXPO_ACCESS_TOKEN: 'test-expo-token',
      PUSH_MAX_PER_SECOND: 500,
      FRONTEND_BASE_URL: 'https://app.gridx.example',
      PUBLIC_API_BASE_URL: 'https://api.gridx.example',
      COMPANY_ADDRESS: '1 Test Street, Test City',
      UNSUBSCRIBE_TOKEN_KEY_ID: 'test-1',
      UNSUBSCRIBE_TOKEN_SECRETS: { 'test-1': 'test-secret-that-is-at-least-32-chars' },
      SHUTDOWN_TIMEOUT_MS: 8000,
      LOG_LEVEL: 'info',
    });
  });

  it('splits KAFKA_BROKERS into a list', () => {
    expect(parseConfig({ ...requiredEnv, KAFKA_BROKERS: 'a:9092, b:9092' }).KAFKA_BROKERS).toEqual([
      'a:9092',
      'b:9092',
    ]);
  });

  it('converts HTTP_PORT from string to number', () => {
    expect(parseConfig({ ...requiredEnv, HTTP_PORT: '8080' }).HTTP_PORT).toBe(8080);
  });

  it('names the variable when a value is invalid', () => {
    const problems = problemsFor({ HTTP_PORT: 'abc' });

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^HTTP_PORT: /);
  });

  it('reports every invalid variable at once', () => {
    const problems = problemsFor({ HTTP_PORT: '-1', LOG_LEVEL: 'loud', NODE_ENV: 'staging' });

    expect(problems.map((p) => p.split(':')[0]).toSorted()).toEqual([
      'HTTP_PORT',
      'LOG_LEVEL',
      'NODE_ENV',
    ]);
  });

  it('puts every problem in the error message', () => {
    expect(() => parseConfig({ ...requiredEnv, LOG_LEVEL: 'loud' })).toThrow(/LOG_LEVEL: /);
  });

  it('names every missing required variable', () => {
    let problems: string[] = [];

    try {
      parseConfig({});
    } catch (error) {
      if (error instanceof ConfigError) {
        problems = error.problems;
      }
    }

    expect(problems.map((p) => p.split(':')[0]).toSorted()).toEqual([
      'AUTH_SERVICE_GRPC_URL',
      'COMPANY_ADDRESS',
      'DATABASE_URL',
      'EXPO_ACCESS_TOKEN',
      'FRONTEND_BASE_URL',
      'MAILTRAP_API_KEY',
      'MAILTRAP_FROM_EMAIL',
      'PUBLIC_API_BASE_URL',
      'REDIS_URL',
      'UNSUBSCRIBE_TOKEN_KEY_ID',
      'UNSUBSCRIBE_TOKEN_SECRETS',
    ]);
  });

  it.each(['99', '601', 'fast'])('rejects PUSH_MAX_PER_SECOND=%s', (value) => {
    expect(() => parseConfig({ ...testEnv, PUSH_MAX_PER_SECOND: value })).toThrow(
      /PUSH_MAX_PER_SECOND/,
    );
  });

  it.each([undefined, ''])('requires an inbox ID in sandbox mode (%j)', (inboxId) => {
    expect(problemsFor({ MAILTRAP_INBOX_ID: inboxId })).toEqual([
      'MAILTRAP_INBOX_ID: required when MAILTRAP_SANDBOX is true',
    ]);
  });

  it('needs no inbox ID when the sandbox is off', () => {
    const config = parseConfig({
      ...requiredEnv,
      MAILTRAP_SANDBOX: 'false',
      MAILTRAP_INBOX_ID: '',
    });

    expect(config.MAILTRAP_SANDBOX).toBe(false);
    expect(config.MAILTRAP_INBOX_ID).toBeUndefined();
  });

  it('rejects an auth URL without http', () => {
    expect(problemsFor({ AUTH_SERVICE_GRPC_URL: 'auth-service:50051' })[0]).toMatch(
      /^AUTH_SERVICE_GRPC_URL: /,
    );
  });

  it('reads several key:secret pairs', () => {
    const config = parseConfig({
      ...requiredEnv,
      UNSUBSCRIBE_TOKEN_KEY_ID: 'key-2',
      UNSUBSCRIBE_TOKEN_SECRETS: ` key-1:${'a'.repeat(32)} , key-2:${'b'.repeat(32)}`,
    });

    expect(config.UNSUBSCRIBE_TOKEN_SECRETS).toEqual({
      'key-1': 'a'.repeat(32),
      'key-2': 'b'.repeat(32),
    });
  });

  it.each([
    ['a short secret', 'test-1:short', 'UNSUBSCRIBE_TOKEN_SECRETS'],
    ['a pair without a secret', 'test-1', 'UNSUBSCRIBE_TOKEN_SECRETS'],
    ['an empty list', '', 'UNSUBSCRIBE_TOKEN_SECRETS'],
    ['a key ID with a space', `my key:${'a'.repeat(32)}`, 'UNSUBSCRIBE_TOKEN_SECRETS'],
  ])('rejects %s', (_name, secrets, variable) => {
    expect(problemsFor({ UNSUBSCRIBE_TOKEN_SECRETS: secrets })[0]).toMatch(
      new RegExp(`^${variable}: `),
    );
  });

  it('rejects a current key ID that has no secret', () => {
    expect(problemsFor({ UNSUBSCRIBE_TOKEN_KEY_ID: 'test-2' })).toEqual([
      'UNSUBSCRIBE_TOKEN_KEY_ID: must be one of the keys in UNSUBSCRIBE_TOKEN_SECRETS',
    ]);
  });
});
