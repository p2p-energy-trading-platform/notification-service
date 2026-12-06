export const MAX_ATTEMPTS = 6;

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

// Wait before attempt 2, 3, 4, 5 and 6. Attempt 1 is sent immediately.
const RETRY_DELAYS_MS = [30 * SECOND, 2 * MINUTE, 8 * MINUTE, 20 * MINUTE, 30 * MINUTE];

const MAX_JITTER = 0.2;

// Delay after a failed attempt, plus 0-20% jitter so retries from one outage do not all
// hit the provider at the same moment.
export function retryDelayMs(failedAttempt: number, random: () => number = Math.random): number {
  const index = Math.min(Math.max(failedAttempt, 1), RETRY_DELAYS_MS.length) - 1;
  const base = RETRY_DELAYS_MS[index]!;

  return Math.round(base * (1 + random() * MAX_JITTER));
}
