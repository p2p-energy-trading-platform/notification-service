import { z } from 'zod';

export const SERVICE_ROLES = ['api', 'consumer', 'worker'] as const;

export type ServiceRole = (typeof SERVICE_ROLES)[number];

const serviceRolesFromEnv = z
  .string()
  .default(SERVICE_ROLES.join(','))
  .transform((value) => [
    ...new Set(
      value
        .split(',')
        .map((role) => role.trim())
        .filter(Boolean),
    ),
  ])
  .pipe(z.array(z.enum(SERVICE_ROLES)).min(1, 'at least one role is required'));

const baseSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),

  SERVICE_ROLES: serviceRolesFromEnv,

  DATABASE_URL: z.url(),
  REDIS_URL: z.url(),

  KAFKA_BROKERS: z
    .string()
    .default('localhost:9092')
    .transform((value) =>
      value
        .split(',')
        .map((broker) => broker.trim())
        .filter(Boolean),
    )
    .pipe(z.array(z.string()).min(1, 'at least one broker is required')),
  KAFKA_CLIENT_ID: z.string().min(1).default('notification-service'),
  KAFKA_GROUP_ID: z.string().min(1).default('notification-service'),
  KAFKA_TRADE_EXECUTED_TOPIC: z.string().min(1).default('trade.executed'),
  KAFKA_ORDER_ACCEPTED_TOPIC: z.string().min(1).default('order.accepted'),
  KAFKA_ORDER_STATE_TOPIC: z.string().min(1).default('order.state'),
  KAFKA_USER_EVENTS_TOPIC: z.string().min(1).default('realtime.user-events.v1'),
  KAFKA_DLQ_TOPIC: z.string().min(1).default('notification.dlq.v1'),

  HTTP_HOST: z.string().default('0.0.0.0'),
  HTTP_PORT: z.coerce.number().int().positive().default(3000),

  GRPC_HOST: z.string().default('0.0.0.0'),
  GRPC_PORT: z.coerce.number().int().nonnegative().default(50051),

  AUTH_SERVICE_GRPC_URL: z.url({ protocol: /^https?$/ }),

  MAILTRAP_API_KEY: z.string().min(1),
  MAILTRAP_FROM_EMAIL: z.email(),
  MAILTRAP_FROM_NAME: z.string().min(1).default('GridX'),
  MAILTRAP_SANDBOX: z.stringbool().default(true), // false = send to real users
  MAILTRAP_INBOX_ID: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.coerce.number().int().positive().optional(),
  ),

  FRONTEND_BASE_URL: z.url({ protocol: /^https?$/ }),
  COMPANY_ADDRESS: z.string().trim().min(1),

  SHUTDOWN_TIMEOUT_MS: z.coerce.number().int().positive().default(8000),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export const envSchema = baseSchema.refine(
  (env) => !env.MAILTRAP_SANDBOX || env.MAILTRAP_INBOX_ID !== undefined,
  { path: ['MAILTRAP_INBOX_ID'], message: 'required when MAILTRAP_SANDBOX is true' },
);

export type Env = z.infer<typeof envSchema>;
