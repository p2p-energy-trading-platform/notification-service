import type { FastifyBaseLogger } from 'fastify';

import type { ServiceRole } from './config/schema.js';
import type { AppConfig } from './config/types.js';
import type { DbClient } from './infrastructure/database/client.js';
import type { RedisClient } from './infrastructure/redis/client.js';
import { createKafkaConsumer } from './consumer/kafka-consumer.js';
import { createEmailSender } from './delivery/channels/email.js';
import { createInAppSender } from './delivery/channels/in-app.js';
import { createPushSender } from './delivery/channels/push.js';
import { createUserRateLimiter } from './delivery/rate-limit.js';
import { createDeliveryWorker } from './delivery/worker.js';
import { createUnreadCounter } from './features/inbox/unread-count.js';
import { createPreferenceCache } from './features/preferences/cache.js';
import { createUnsubscribeTokens } from './features/unsubscribe/token.js';
import { createAuthClient } from './infrastructure/auth-client/client.js';
import { createMailtrapProvider } from './infrastructure/email/mailtrap-provider.js';
import { createExpoPushProvider } from './infrastructure/push/expo-provider.js';
import { createPushRateLimiter } from './infrastructure/push/rate-limiter.js';
import { createPushReceiptJob } from './jobs/push-receipts.js';
import { createRealtimePublisher, withPublisher } from './realtime/publisher.js';
import { createGrpcServer } from './transport/grpc/server.js';

export interface Component {
  readonly role: ServiceRole;
  start(): Promise<void>;
  stop(): Promise<void>;

  readonly readiness?: {
    readonly name: string;
    check(): Promise<boolean>;
  };
}

// Builds the components for the enabled roles. The 'api' role runs the gRPC server.
export interface RoleComponentDeps {
  config: AppConfig;
  log: FastifyBaseLogger;
  db: () => DbClient;
  redis: () => RedisClient;
}

export function createRoleComponents(deps: RoleComponentDeps): Component[] {
  const roles = deps.config.SERVICE_ROLES;
  const components: Component[] = [];
  const unsubscribeTokens = createUnsubscribeTokens({
    keyId: deps.config.UNSUBSCRIBE_TOKEN_KEY_ID,
    secrets: deps.config.UNSUBSCRIBE_TOKEN_SECRETS,
  });

  const preferences = createPreferenceCache(deps);

  if (roles.includes('consumer')) {
    components.push(createKafkaConsumer({ ...deps, loadSettings: preferences.load }));
  }

  if (roles.includes('worker')) {
    const publisher = createRealtimePublisher(deps);
    const rateLimiter = createUserRateLimiter(deps);
    const inApp = createInAppSender({
      db: deps.db,
      unreadCounter: createUnreadCounter(deps),
      publisher,
      rateLimiter,
    });

    const auth = createAuthClient({ url: deps.config.AUTH_SERVICE_GRPC_URL });
    const email = createEmailSender({
      db: deps.db,
      loadSettings: preferences.load,
      auth,
      provider: createMailtrapProvider(deps.config),
      webAppUrl: deps.config.FRONTEND_BASE_URL,
      companyAddress: deps.config.COMPANY_ADDRESS,
      unsubscribeTokens,
      publicApiUrl: deps.config.PUBLIC_API_BASE_URL,
      rateLimiter,
    });

    const pushProvider = createExpoPushProvider({
      accessToken: deps.config.EXPO_ACCESS_TOKEN,
      limiter: createPushRateLimiter({
        redis: deps.redis,
        maxPerSecond: deps.config.PUSH_MAX_PER_SECOND,
      }),
    });
    const push = createPushSender({
      db: deps.db,
      log: deps.log,
      provider: pushProvider,
      loadSettings: preferences.load,
      rateLimiter,
    });
    const receipts = createPushReceiptJob({ db: deps.db, log: deps.log, provider: pushProvider });

    const worker = withPublisher(
      createDeliveryWorker({ log: deps.log, db: deps.db, senders: [inApp, email, push] }),
      publisher,
    );

    components.push({
      ...worker,
      async start() {
        await worker.start();
        receipts.start();
      },
      async stop() {
        await receipts.stop();
        await worker.stop();
        auth.close();
      },
    });
  }

  if (roles.includes('api')) {
    const publisher = createRealtimePublisher(deps);
    const server = createGrpcServer({
      host: deps.config.GRPC_HOST,
      port: deps.config.GRPC_PORT,
      log: deps.log,
      db: deps.db,
      redis: deps.redis,
      publisher,
      unsubscribeTokens,
      preferenceCache: preferences,
    });

    components.push(withPublisher(server, publisher));
  }

  return components;
}
