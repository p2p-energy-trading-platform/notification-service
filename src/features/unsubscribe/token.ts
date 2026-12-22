import { createHmac, timingSafeEqual } from 'node:crypto';

import { z } from 'zod';

import { CATEGORIES, type Category } from '../preferences/defaults.js';

export const TOKEN_LIFETIME_SECONDS = 60 * 24 * 60 * 60; // 60 days

export type UnsubscribeTokenProblem = 'invalid' | 'expired';

export class UnsubscribeTokenError extends Error {
  override name = 'UnsubscribeTokenError';

  constructor(readonly problem: UnsubscribeTokenProblem) {
    super(problem === 'expired' ? 'Unsubscribe link has expired' : 'Unsubscribe link is not valid');
  }
}

export interface UnsubscribeTarget {
  userId: string;
  category: Category;
}

export interface UnsubscribeTokenOptions {
  keyId: string; // signs new tokens
  secrets: Readonly<Record<string, string>>; // checks tokens: { 'key-1': 'secret', ... }
  now?: () => number; // milliseconds, for tests
}

export interface UnsubscribeTokens {
  create(target: UnsubscribeTarget): string;
  verify(token: string): UnsubscribeTarget;
}

// Short field names keep the link short.
const payloadSchema = z.object({
  k: z.string(), // key ID
  u: z.uuid(), // user ID
  c: z.enum(CATEGORIES), // category
  e: z.number().int(), // expires, Unix seconds
});

function sign(payload: string, secret: string): Buffer {
  return createHmac('sha256', secret).update(payload).digest();
}

// Token = base64url(JSON payload) + "." + base64url(HMAC-SHA256 of the payload)
export function createUnsubscribeTokens(options: UnsubscribeTokenOptions): UnsubscribeTokens {
  const now = options.now ?? Date.now;
  const currentSecret = options.secrets[options.keyId];

  if (currentSecret === undefined) {
    throw new Error(`No secret for unsubscribe key "${options.keyId}"`);
  }

  return {
    create({ userId, category }) {
      const expires = Math.floor(now() / 1_000) + TOKEN_LIFETIME_SECONDS;
      const payload = Buffer.from(
        JSON.stringify({ k: options.keyId, u: userId, c: category, e: expires }),
      ).toString('base64url');

      return `${payload}.${sign(payload, currentSecret).toString('base64url')}`;
    },

    verify(token) {
      const [payload, signature, extra] = token.split('.');

      if (!payload || !signature || extra !== undefined) {
        throw new UnsubscribeTokenError('invalid');
      }

      let fields: z.infer<typeof payloadSchema>;
      try {
        fields = payloadSchema.parse(JSON.parse(Buffer.from(payload, 'base64url').toString()));
      } catch {
        throw new UnsubscribeTokenError('invalid');
      }

      const secret = Object.hasOwn(options.secrets, fields.k)
        ? options.secrets[fields.k]
        : undefined;
      const expected = secret === undefined ? undefined : sign(payload, secret);
      const actual = Buffer.from(signature, 'base64url');

      if (!expected || actual.length !== expected.length || !timingSafeEqual(actual, expected)) {
        throw new UnsubscribeTokenError('invalid');
      }

      if (fields.e * 1_000 <= now()) {
        throw new UnsubscribeTokenError('expired');
      }

      return { userId: fields.u, category: fields.c };
    },
  };
}
