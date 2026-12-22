import { describe, expect, it } from 'vitest';

import { emailSkipReason } from '../../src/delivery/email-policy.js';
import { hashEmail } from '../../src/features/suppressions/suppressions.js';

describe('emailSkipReason', () => {
  it.each([
    ['ACTIVE', 'trading', undefined],
    ['ACTIVE', 'security', undefined],
    ['PENDING', 'trading', 'email_unverified'],
    ['PENDING', 'security', undefined],
    ['SUSPENDED', 'trading', 'user_inactive'],
    ['SUSPENDED', 'security', 'user_inactive'],
    ['DISABLED', 'trading', 'user_inactive'],
    ['DISABLED', 'security', 'user_inactive'],
    ['', 'trading', 'user_inactive'],
    ['DELETED', 'security', 'user_inactive'],
  ] as const)('%j user, %s email -> %s', (status, category, reason) => {
    expect(emailSkipReason(status, category)).toBe(reason);
  });
});

describe('hashEmail', () => {
  it('is the SHA-256 of the lowercase, trimmed address', () => {
    expect(hashEmail('user@example.com')).toBe(
      'b4c9a289323b21a01c3e940f150eb9b8c542587f1abfd8f0e1cc1ffc5e475514',
    );
  });

  it('ignores case and surrounding spaces', () => {
    expect(hashEmail('  User@Example.COM ')).toBe(hashEmail('user@example.com'));
  });

  it('never contains the address', () => {
    expect(hashEmail('user@example.com')).not.toContain('user');
  });
});
