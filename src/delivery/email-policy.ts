import type { Category } from '../features/preferences/defaults.js';

export type EmailSkipReason = 'user_inactive' | 'email_unverified';

// Security emails also go to unverified addresses, e.g. "a new device signed in".
const SENT_WHEN_UNVERIFIED: ReadonlySet<Category> = new Set(['security']);

// status comes from Auth Service. Unknown values are skipped, never emailed.
export function emailSkipReason(status: string, category: Category): EmailSkipReason | undefined {
  if (status === 'ACTIVE') {
    return undefined;
  }

  if (status === 'PENDING') {
    return SENT_WHEN_UNVERIFIED.has(category) ? undefined : 'email_unverified';
  }

  return 'user_inactive'; // SUSPENDED, DISABLED or unknown
}
