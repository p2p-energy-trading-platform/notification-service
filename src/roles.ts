import type { FastifyBaseLogger } from 'fastify';

import type { ServiceRole } from './config/schema.js';
import type { AppConfig } from './config/types.js';
import type { DbClient } from './infrastructure/database/client.js';
import type { RedisClient } from './infrastructure/redis/client.js';
import { createKafkaConsumer } from './consumer/kafka-consumer.js';
import { createInAppSender } from './delivery/channels/in-app.js';
import { createDeliveryWorker } from './delivery/worker.js';
import { createUnreadCounter } from './features/inbox/unread-count.js';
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

  if (roles.includes('consumer')) {
    components.push(createKafkaConsumer(deps));
  }

  if (roles.includes('worker')) {
    const publisher = createRealtimePublisher(deps);
    const inApp = createInAppSender({
      db: deps.db,
      unreadCounter: createUnreadCounter(deps),
      publisher,
    });

    components.push(
      withPublisher(
        createDeliveryWorker({ log: deps.log, db: deps.db, senders: [inApp] }),
        publisher,
      ),
    );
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
    });

    components.push(withPublisher(server, publisher));
  }

  return components;
}
