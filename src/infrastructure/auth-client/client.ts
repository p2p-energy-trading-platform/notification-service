import { Code, ConnectError, createClient } from '@connectrpc/connect';
import { createGrpcTransport, Http2SessionManager } from '@connectrpc/connect-node';
import { AuthService } from '@p2p-energy-trading-platform/typescript-sdk/gen/gridx/auth/v1/auth_pb';

import { DeliveryError } from '../../delivery/errors.js';

export interface AuthUser {
  email: string;
  name: string;
  status: string; // PENDING (email not verified), ACTIVE, SUSPENDED or DISABLED
}

export interface AuthClient {
  getUser(userId: string): Promise<AuthUser>;
  close(): void;
}

export interface AuthClientOptions {
  url: string;
  timeoutMs?: number;
}

const NEVER_WORKS = new Set([Code.NotFound, Code.InvalidArgument]);

function toDeliveryError(error: unknown): DeliveryError {
  const { code, rawMessage } = ConnectError.from(error);
  const permanent = NEVER_WORKS.has(code);

  return new DeliveryError(`Auth Service error (${Code[code]}): ${rawMessage}`, {
    permanent,
    code: permanent ? 'user_not_found' : 'auth_unavailable',
    cause: error,
  });
}

export function createAuthClient({ url, timeoutMs = 5_000 }: AuthClientOptions): AuthClient {
  const sessionManager = new Http2SessionManager(url);
  const client = createClient(AuthService, createGrpcTransport({ baseUrl: url, sessionManager }));

  return {
    async getUser(userId) {
      try {
        const { email, name, status } = await client.getUser({ userId }, { timeoutMs });

        return { email, name, status };
      } catch (error) {
        throw toDeliveryError(error);
      }
    },

    close() {
      sessionManager.abort();
    },
  };
}
