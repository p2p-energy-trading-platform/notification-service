import http2 from 'node:http2';
import type { AddressInfo } from 'node:net';

import { Code, ConnectError, type Interceptor } from '@connectrpc/connect';
import { connectNodeAdapter } from '@connectrpc/connect-node';
import { NotificationService } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/notification/v1/notification_pb';
import type { FastifyBaseLogger } from 'fastify';
import { z } from 'zod';

import { InvalidCursorError, NotificationNotFoundError } from '../../features/inbox/errors.js';
import { createUnreadCounter } from '../../features/inbox/unread-count.js';
import { UnsubscribeTokenError, type UnsubscribeTokens } from '../../features/unsubscribe/token.js';
import { MandatoryCategoryError } from '../../features/unsubscribe/unsubscribe.js';
import type { PreferenceCache } from '../../features/preferences/cache.js';
import type { DbClient } from '../../infrastructure/database/client.js';
import type { RedisClient } from '../../infrastructure/redis/client.js';
import type { RealtimePublisher } from '../../realtime/publisher.js';
import type { Component } from '../../roles.js';
import { createNotificationService } from './notification-service.js';

export interface GrpcServerOptions {
  host: string;
  port: number;
  log: FastifyBaseLogger;
  db: () => DbClient;
  redis: () => RedisClient;
  publisher: RealtimePublisher;
  unsubscribeTokens: UnsubscribeTokens;
  preferenceCache?: PreferenceCache;
}

export interface GrpcServer extends Component {
  port(): number;
}

function errorInterceptor(log: FastifyBaseLogger): Interceptor {
  return (next) => async (request) => {
    try {
      return await next(request);
    } catch (error) {
      if (error instanceof ConnectError) {
        throw error;
      }

      if (error instanceof NotificationNotFoundError) {
        throw new ConnectError(error.message, Code.NotFound);
      }

      if (error instanceof z.ZodError) {
        throw new ConnectError(z.prettifyError(error), Code.InvalidArgument); // e.g. '✖ must be an Expo push token → at expoToken'
      }

      if (error instanceof InvalidCursorError) {
        throw new ConnectError(error.message, Code.InvalidArgument);
      }

      if (error instanceof UnsubscribeTokenError) {
        const code = error.problem === 'expired' ? Code.FailedPrecondition : Code.InvalidArgument;
        throw new ConnectError(error.message, code);
      }

      if (error instanceof MandatoryCategoryError) {
        throw new ConnectError(error.message, Code.PermissionDenied);
      }

      log.error({ err: error, procedure: request.url }, 'gRPC request failed');
      throw new ConnectError('internal error', Code.Internal);
    }
  };
}

export function createGrpcServer(options: GrpcServerOptions): GrpcServer {
  const { host, log } = options;

  const unreadCounter = createUnreadCounter(options);

  const handler = connectNodeAdapter({
    grpc: true,
    grpcWeb: false,
    connect: false,
    interceptors: [errorInterceptor(log)],
    routes: (router) =>
      router.service(
        NotificationService,
        createNotificationService({
          db: options.db,
          unreadCounter,
          publisher: options.publisher,
          unsubscribeTokens: options.unsubscribeTokens,
          ...(options.preferenceCache && { preferenceCache: options.preferenceCache }),
          log,
        }),
      ),
  });

  const server = http2.createServer(handler);
  const sessions = new Set<http2.ServerHttp2Session>();

  server.on('session', (session) => {
    sessions.add(session);
    session.once('close', () => sessions.delete(session));
  });

  return {
    role: 'api',

    port() {
      return (server.address() as AddressInfo).port;
    },

    async start() {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(options.port, host, () => {
          server.off('error', reject);
          resolve();
        });
      });

      log.info({ grpc: `${host}:${this.port()}` }, 'gRPC server listening');
    },

    // Stops new calls and lets in-flight calls finish.
    async stop() {
      if (!server.listening) {
        return;
      }

      const closed = new Promise<void>((resolve) => server.close(() => resolve()));

      for (const session of sessions) {
        session.close();
      }

      await closed;
    },
  };
}
