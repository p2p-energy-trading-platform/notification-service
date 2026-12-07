import { Code, ConnectError, type HandlerContext } from '@connectrpc/connect';
import { z } from 'zod';

export const USER_ID_HEADER = 'x-gridx-user-id';

const userIdSchema = z.uuid();

export function callerUserId(context: HandlerContext): string {
  const result = userIdSchema.safeParse(context.requestHeader.get(USER_ID_HEADER));

  if (!result.success) {
    throw new ConnectError(`missing or invalid ${USER_ID_HEADER}`, Code.Unauthenticated);
  }

  return result.data;
}
