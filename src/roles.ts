import type { FastifyBaseLogger } from 'fastify';

import type { ServiceRole } from './config/schema.js';
import type { AppConfig } from './config/types.js';
import type { DbClient } from './infrastructure/database/client.js';
import { createKafkaConsumer } from './consumer/kafka-consumer.js';
import { createDeliveryWorker } from './delivery/worker.js';

export interface Component {
  readonly role: ServiceRole;
  start(): Promise<void>;
  stop(): Promise<void>;

  readonly readiness?: {
    readonly name: string;
    check(): Promise<boolean>;
  };
}

// Builds the background components for the enabled roles.
// The 'api' role has no component: it controls which HTTP/gRPC routes are registered.
export interface RoleComponentDeps {
  config: AppConfig;
  log: FastifyBaseLogger;
  db: () => DbClient;
}

export function createRoleComponents(deps: RoleComponentDeps): Component[] {
  const roles = deps.config.SERVICE_ROLES;
  const components: Component[] = [];

  if (roles.includes('consumer')) {
    components.push(createKafkaConsumer(deps));
  }

  if (roles.includes('worker')) {
    components.push(createDeliveryWorker({ log: deps.log, db: deps.db, senders: [] }));
  }

  return components;
}
