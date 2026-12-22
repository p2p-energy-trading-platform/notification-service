import { describe, expect, it } from 'vitest';

import {
  createUnsubscribeTokens,
  TOKEN_LIFETIME_SECONDS,
  UnsubscribeTokenError,
} from '../../src/features/unsubscribe/token.js';

const USER = '0b9f3c1e-5d0a-4b57-9a58-3a3f1f1c2d10';
const KEY_1 = 'a'.repeat(32);
const KEY_2 = 'b'.repeat(32);
const START = Date.parse('2026-12-01T00:00:00Z');
const DAY = 24 * 60 * 60 * 1_000;

function tokens(keyId = 'key-1', secrets: Record<string, string> = { 'key-1': KEY_1 }, at = START) {
  return createUnsubscribeTokens({ keyId, secrets, now: () => at });
}

function problem(verify: () => unknown): string {
  try {
    verify();
  } catch (error) {
    if (error instanceof UnsubscribeTokenError) return error.problem;
    throw error;
  }
  throw new Error('Expected the token to be rejected');
}

function payloadOf(token: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString()) as Record<
    string,
    unknown
  >;
}

function withPayload(token: string, change: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify({ ...payloadOf(token), ...change })).toString(
    'base64url',
  );
  return `${payload}.${token.split('.')[1]}`;
}

const target = { userId: USER, category: 'trading' } as const;

describe('unsubscribe tokens', () => {
  it('gives back the user and category it was made for', () => {
    const token = tokens().create(target);

    expect(token).toMatch(/^[\w-]+\.[\w-]+$/); // safe in a URL without escaping
    expect(tokens().verify(token)).toEqual(target);
  });

  it('carries the key ID and expires after 60 days', () => {
    expect(payloadOf(tokens().create(target))).toEqual({
      k: 'key-1',
      u: USER,
      c: 'trading',
      e: START / 1_000 + TOKEN_LIFETIME_SECONDS,
    });
  });

  it('works on day 59 and has expired on day 60', () => {
    const token = tokens().create(target);

    expect(tokens('key-1', undefined, START + 59 * DAY).verify(token)).toEqual(target);
    expect(problem(() => tokens('key-1', undefined, START + 60 * DAY).verify(token))).toBe(
      'expired',
    );
  });

  it.each([
    ['another user', { u: '11111111-1111-4111-8111-111111111111' }],
    ['another category', { c: 'market_alerts' }],
    ['a later expiry', { e: 9_999_999_999 }],
    ['another key ID', { k: 'key-2' }],
  ])('rejects a token changed to %s', (_name, change) => {
    const changed = withPayload(tokens().create(target), change);

    expect(problem(() => tokens('key-1', { 'key-1': KEY_1, 'key-2': KEY_2 }).verify(changed))).toBe(
      'invalid',
    );
  });

  it('rejects a token signed with another secret', () => {
    const forged = tokens('key-1', { 'key-1': KEY_2 }).create(target);

    expect(problem(() => tokens().verify(forged))).toBe('invalid');
  });

  it.each([
    ['empty', ''],
    ['no dot', 'abc'],
    ['three parts', 'a.b.c'],
    ['no signature', 'abc.'],
    ['not JSON', `${Buffer.from('hello').toString('base64url')}.abc`],
    ['missing fields', `${Buffer.from('{"k":"key-1"}').toString('base64url')}.abc`],
    ['unknown category', null],
    ['short signature', null],
  ])('rejects garbage: %s', (name, garbage) => {
    const valid = tokens().create(target);
    const token =
      garbage ??
      (name === 'unknown category'
        ? withPayload(valid, { c: 'marketing' })
        : `${valid.split('.')[0]}.${valid.split('.')[1]!.slice(0, 10)}`);

    expect(problem(() => tokens().verify(token))).toBe('invalid');
  });

  it('rejects a key ID that only exists on Object.prototype', () => {
    const token = withPayload(tokens().create(target), { k: 'constructor' });

    expect(problem(() => tokens().verify(token))).toBe('invalid');
  });

  describe('changing the secret', () => {
    const oldToken = tokens('key-1').create(target);

    it('still accepts old links while the old key is listed, and signs new ones with the new key', () => {
      const both = tokens('key-2', { 'key-1': KEY_1, 'key-2': KEY_2 });

      expect(both.verify(oldToken)).toEqual(target);
      expect(payloadOf(both.create(target)).k).toBe('key-2');
    });

    it('rejects old links once the old key is removed', () => {
      expect(problem(() => tokens('key-2', { 'key-2': KEY_2 }).verify(oldToken))).toBe('invalid');
    });
  });

  it('refuses to start without a secret for the current key', () => {
    expect(() => tokens('key-2')).toThrow(/key-2/);
  });
});
