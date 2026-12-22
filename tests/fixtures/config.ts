import { envSchema } from '../../src/config/schema.js';
import type { AppConfig } from '../../src/config/types.js';

// Minimum valid environment for tests. Nothing connects to these URLs in unit tests.
export const testEnv = {
  NODE_ENV: 'test',
  LOG_LEVEL: 'fatal',
  DATABASE_URL: 'postgres://test:test@localhost:5432/test',
  REDIS_URL: 'redis://localhost:6379',
  AUTH_SERVICE_GRPC_URL: 'http://localhost:50051',
  MAILTRAP_API_KEY: 'test-key',
  MAILTRAP_FROM_EMAIL: 'noreply@gridx.example',
  MAILTRAP_INBOX_ID: '1',
  FRONTEND_BASE_URL: 'https://app.gridx.example',
  COMPANY_ADDRESS: '1 Test Street, Test City',
  UNSUBSCRIBE_TOKEN_KEY_ID: 'test-1',
  UNSUBSCRIBE_TOKEN_SECRETS: 'test-1:test-secret-that-is-at-least-32-chars',
} as const;

export function testConfig(env: Record<string, string> = {}): AppConfig {
  return envSchema.parse({ ...testEnv, ...env });
}
