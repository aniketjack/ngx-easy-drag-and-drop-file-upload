/**
 * Runs `worker` over `items` with at most `concurrency` in flight.
 * Stops starting new items once `signal` aborts; in-flight work is left to the worker to cancel.
 */
export async function runQueue<T>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
  signal?: AbortSignal,
): Promise<void> {
  let next = 0;
  const lanes = Math.max(1, Math.min(concurrency, items.length));

  const lane = async (): Promise<void> => {
    while (next < items.length && !signal?.aborted) {
      const item = items[next++];
      await worker(item);
    }
  };

  await Promise.all(Array.from({ length: lanes }, lane));
}

/**
 * Calls `attempt` until it succeeds or the retry budget is spent.
 * Delays double each time: baseDelayMs, 2×, 4×, ...
 * Aborts are never retried.
 */
export async function withRetries<T>(
  attempt: (n: number) => Promise<T>,
  retries: number,
  baseDelayMs: number,
  sleep: (ms: number) => Promise<void> = defaultSleep,
): Promise<T> {
  let lastError: unknown;
  for (let n = 0; n <= retries; n++) {
    try {
      return await attempt(n);
    } catch (error) {
      lastError = error;
      if (isAbort(error) || n === retries) break;
      await sleep(baseDelayMs * Math.pow(2, n));
    }
  }
  throw lastError;
}

export function isAbort(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError';
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
