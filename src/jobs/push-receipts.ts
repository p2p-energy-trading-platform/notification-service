import type { FastifyBaseLogger } from 'fastify';

import { SETUP_ERRORS } from '../delivery/channels/push.js';
import type { DbClient } from '../infrastructure/database/client.js';
import type { PushProvider } from '../infrastructure/push/provider.js';

export const RECEIPT_CHECK_INTERVAL_MS = 5 * 60_000;
const BATCH_SIZE = 1_000;
const MAX_RUN_MS = 4 * 60_000; // stop before the next run starts
const GIVE_UP_AFTER_HOURS = 24; // Expo keeps receipts for about a day
const LOCK_NAME = 'notification-service:push-receipts';

export interface ReceiptCheckResult {
  checked: number; // receipts that came back
  waiting: number; // not ready yet, asked again next run
  phonesTurnedOff: number;
  deliveriesFailed: number;
  more: boolean; // the batch was full, so more tickets may be due
}

interface DueTicket {
  ticketId: string;
  deliveryId: string;
  pushTokenId: string;
  tooOld: boolean;
}

export interface PushReceiptDeps {
  db: () => DbClient;
  provider: PushProvider;
  log: FastifyBaseLogger;
  batchSize?: number;
}

// One batch. Returns undefined when another copy holds the lock and is already checking.
export async function checkPushReceipts(
  deps: PushReceiptDeps,
): Promise<ReceiptCheckResult | undefined> {
  const { provider, log } = deps;
  const batchSize = deps.batchSize ?? BATCH_SIZE;

  return deps.db().begin(async (tx) => {
    // Released at the end of this transaction, also when the process dies.
    const [lock] = await tx<{ locked: boolean }[]>`
      SELECT pg_try_advisory_xact_lock(hashtext(${LOCK_NAME})) AS locked
    `;
    if (!lock?.locked) {
      return undefined;
    }

    const due = await tx<DueTicket[]>`
      SELECT ticket_id AS "ticketId", delivery_id AS "deliveryId", push_token_id AS "pushTokenId",
             created_at < now() - make_interval(hours => ${GIVE_UP_AFTER_HOURS}) AS "tooOld"
      FROM push_receipts_pending
      WHERE check_after <= now()
      ORDER BY check_after
      LIMIT ${batchSize}
    `;

    const result: ReceiptCheckResult = {
      checked: 0,
      waiting: 0,
      phonesTurnedOff: 0,
      deliveriesFailed: 0,
      more: due.length === batchSize,
    };
    if (due.length === 0) {
      return result;
    }

    const receipts = await provider.getReceipts(due.map((ticket) => ticket.ticketId));
    const finished: string[] = [];
    const notReady: string[] = [];

    for (const ticket of due) {
      const receipt = receipts.get(ticket.ticketId);

      if (!receipt) {
        if (ticket.tooOld) finished.push(ticket.ticketId);
        else notReady.push(ticket.ticketId);
        continue;
      }

      result.checked += 1;
      finished.push(ticket.ticketId);

      if (receipt.status === 'ok') continue;

      if (receipt.error === 'DeviceNotRegistered') {
        const turnedOff = await tx`
          UPDATE push_tokens
          SET is_active = false, deactivated_at = now()
          WHERE id = ${ticket.pushTokenId} AND is_active
        `;
        result.phonesTurnedOff += turnedOff.count;
      } else if (receipt.error !== undefined && SETUP_ERRORS.has(receipt.error)) {
        const failed = await tx`
          UPDATE notification_deliveries
          SET status = 'failed', last_error_code = 'push_invalid_credentials',
              last_error = ${receipt.message.slice(0, 1_000)}
          WHERE id = ${ticket.deliveryId} AND status = 'sent'
        `;
        result.deliveriesFailed += failed.count;
        log.error(
          { deliveryId: ticket.deliveryId, error: receipt.error, message: receipt.message },
          'Push credentials are wrong; fix the Apple or Google setup in Expo',
        );
      } else {
        log.warn(
          { deliveryId: ticket.deliveryId, error: receipt.error, message: receipt.message },
          'Push was not delivered',
        );
      }
    }

    if (finished.length > 0) {
      await tx`DELETE FROM push_receipts_pending WHERE ticket_id IN ${tx(finished)}`;
    }
    if (notReady.length > 0) {
      await tx`
        UPDATE push_receipts_pending
        SET check_after = now() + make_interval(secs => ${RECEIPT_CHECK_INTERVAL_MS / 1_000})
        WHERE ticket_id IN ${tx(notReady)}
      `;
    }
    result.waiting = notReady.length;

    return result;
  });
}

export async function checkAllDueReceipts(
  deps: PushReceiptDeps & { maxRunMs?: number; shouldStop?: () => boolean },
): Promise<ReceiptCheckResult | undefined> {
  const endAt = Date.now() + (deps.maxRunMs ?? MAX_RUN_MS);
  let total: ReceiptCheckResult | undefined;

  for (;;) {
    const batch = await checkPushReceipts(deps);
    if (!batch) return total; // another copy has the lock

    total = {
      checked: (total?.checked ?? 0) + batch.checked,
      waiting: (total?.waiting ?? 0) + batch.waiting,
      phonesTurnedOff: (total?.phonesTurnedOff ?? 0) + batch.phonesTurnedOff,
      deliveriesFailed: (total?.deliveriesFailed ?? 0) + batch.deliveriesFailed,
      more: batch.more,
    };

    if (!batch.more || Date.now() >= endAt || deps.shouldStop?.()) return total;
  }
}

export function createPushReceiptJob(deps: PushReceiptDeps & { intervalMs?: number }) {
  const intervalMs = deps.intervalMs ?? RECEIPT_CHECK_INTERVAL_MS;
  let timer: NodeJS.Timeout | undefined;
  let running: Promise<void> | undefined;
  let stopped = false;

  async function tick() {
    try {
      const result = await checkAllDueReceipts({ ...deps, shouldStop: () => stopped });

      if (result && (result.phonesTurnedOff > 0 || result.deliveriesFailed > 0)) {
        deps.log.info(result, 'Checked push receipts');
      }
    } catch (error) {
      deps.log.error({ err: error }, 'Push receipt check failed');
    }
  }

  return {
    start() {
      stopped = false;
      timer = setInterval(() => {
        running ??= tick().finally(() => (running = undefined));
      }, intervalMs);
    },

    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
