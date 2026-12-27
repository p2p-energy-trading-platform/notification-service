import { describe, expect, it } from 'vitest';

import { buildPushMessages } from '../../src/delivery/channels/push-message.js';
import { notificationTypes } from '../../src/templates/registry.js';
import { samples } from '../fixtures/notification-samples.js';

const PRIVATE_VALUES = {
  name: 'Aisha Rahman',
  email: 'aisha.rahman@example.com',
  address: '12 Palm Street, Dubai',
  balance: 'AED 5,230.75',
  code: '482913',
};

const FORBIDDEN = [
  /[\w.+-]+@[\w-]+\.[\w.]+/, // an email address
  /(?<![\d.,])\d{4,8}(?![\d.,])/, // a code like 482913
  /\b(balance|password|passcode|pin|otp|code|iban|card|address)\b/i,
];

function pushText(type: string): string {
  const data = { ...(samples[type] as Record<string, unknown>), ...PRIVATE_VALUES };
  const [message] = buildPushMessages({ type, data }, ['ExponentPushToken[test]']);

  return `${message?.title}\n${message?.body}`;
}

describe('push text privacy', () => {
  it('has a sample for every notification type', () => {
    expect([...notificationTypes.keys()].filter((type) => !(type in samples))).toEqual([]);
  });

  describe.each([...notificationTypes.keys()])('%s', (type) => {
    it('never shows private values', () => {
      const text = pushText(type);

      for (const value of Object.values(PRIVATE_VALUES)) {
        expect(text).not.toContain(value);
      }
    });

    it.each(FORBIDDEN)('does not match %s', (pattern) => {
      expect(pushText(type)).not.toMatch(pattern);
    });
  });
});
