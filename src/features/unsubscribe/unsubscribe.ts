import type { DbClient } from '../../infrastructure/database/client.js';
import type { PreferenceCache } from '../preferences/cache.js';
import { type Category, MANDATORY_CATEGORIES } from '../preferences/defaults.js';
import type { UnsubscribeTokens } from './token.js';

export class MandatoryCategoryError extends Error {
  override name = 'MandatoryCategoryError';

  constructor(readonly category: Category) {
    super(`${category} emails cannot be turned off`);
  }
}

export async function unsubscribeByToken(
  sql: DbClient,
  tokens: UnsubscribeTokens,
  token: string,
  cache?: Pick<PreferenceCache, 'clear'>,
): Promise<Category> {
  const { userId, category } = tokens.verify(token);

  if (MANDATORY_CATEGORIES.has(category)) {
    throw new MandatoryCategoryError(category);
  }

  await sql`
    INSERT INTO notification_preferences (user_id, category, channel, enabled)
    VALUES (${userId}, ${category}, 'email', false)
    ON CONFLICT (user_id, category, channel) DO UPDATE SET enabled = false
  `;
  await cache?.clear(userId);

  return category;
}
