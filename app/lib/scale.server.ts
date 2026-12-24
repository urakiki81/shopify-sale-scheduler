import type { AdminGraphQLClient } from "./metafield-sync.server";

export interface RetryOptions {
  maxRetries?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRetryableError(err: unknown): boolean {
  if (!err) return false;
  const msg = err instanceof Error ? err.message : String(err);
  return (
    /429|502|503|504|throttl|rate.?limit|econnreset|etimedout|socket hang up|fetch failed/i.test(
      msg,
    )
  );
}

function computeDelay(attempt: number, baseDelayMs: number, maxDelayMs: number): number {
  const exp = Math.min(maxDelayMs, baseDelayMs * 2 ** attempt);
  const jitter = Math.floor(Math.random() * Math.min(250, exp * 0.25));
  return exp + jitter;
}

/**
 * Retries transient Shopify API / network failures with exponential backoff + jitter.
 */
export async function withShopifyRetry<T>(
  fn: () => Promise<T>,
  opts: RetryOptions = {},
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 350;
  const maxDelayMs = opts.maxDelayMs ?? 4000;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt >= maxRetries || !isRetryableError(err)) {
        throw err;
      }
      await sleep(computeDelay(attempt, baseDelayMs, maxDelayMs));
    }
  }
  throw lastErr;
}

/**
 * Wraps a Shopify Admin GraphQL client so HTTP 429 / 5xx and GraphQL THROTTLED
 * errors automatically retry with exponential backoff.
 */
export function createRetryingAdminClient(
  admin: AdminGraphQLClient,
  opts: RetryOptions = {},
): AdminGraphQLClient {
  const maxRetries = opts.maxRetries ?? 3;
  const baseDelayMs = opts.baseDelayMs ?? 400;
  const maxDelayMs = opts.maxDelayMs ?? 4000;

  return {
    graphql: async (query, options) => {
      let lastResponse: Response | null = null;
      let lastError: unknown;

      for (let attempt = 0; attempt <= maxRetries; attempt++) {
        try {
          const response = await admin.graphql(query, options);
          lastResponse = response;

          // Retry on HTTP 429 (Too Many Requests) or 5xx transient errors
          if (response.status === 429 || response.status >= 500) {
            if (attempt < maxRetries) {
              const retryAfterSec = Number(response.headers.get("retry-after") || "0");
              const delay =
                Number.isFinite(retryAfterSec) && retryAfterSec > 0
                  ? Math.min(maxDelayMs, retryAfterSec * 1000)
                  : computeDelay(attempt, baseDelayMs, maxDelayMs);
              await sleep(delay);
              continue;
            }
            return response;
          }

          // Inspect a cloned response for GraphQL THROTTLED errors without consuming body
          if (attempt < maxRetries && typeof response.clone === "function") {
            try {
              const cloned = (await response.clone().json()) as {
                errors?: Array<{
                  message?: string;
                  extensions?: { code?: string };
                }>;
              };
              const isThrottled = Array.isArray(cloned?.errors)
                ? cloned.errors.some(
                    (e) =>
                      e?.extensions?.code === "THROTTLED" ||
                      /throttl/i.test(e?.message || ""),
                  )
                : false;

              if (isThrottled) {
                await sleep(computeDelay(attempt, baseDelayMs, maxDelayMs));
                continue;
              }
            } catch {
              // Non-JSON response — return as-is
            }
          }

          return response;
        } catch (err) {
          lastError = err;
          if (attempt >= maxRetries || !isRetryableError(err)) {
            throw err;
          }
          await sleep(computeDelay(attempt, baseDelayMs, maxDelayMs));
        }
      }

      if (lastResponse) return lastResponse;
      throw lastError ?? new Error("Shopify GraphQL request failed after retries.");
    },
  };
}

export interface ConcurrencyOptions {
  /** Optional per-item timeout in milliseconds so one stalled shop cannot block a worker. */
  itemTimeoutMs?: number;
}

/**
 * Bounded-concurrency worker pool for high-scale multi-tenant batch processing.
 * Preserves output order corresponding to input `items`.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
  opts: ConcurrencyOptions = {},
): Promise<R[]> {
  if (items.length === 0) return [];

  const limit = Math.max(1, Math.min(items.length, Math.floor(concurrency)));
  const results = new Array<R>(items.length);
  let cursor = 0;

  const runItem = async (item: T, index: number): Promise<R> => {
    const timeoutMs = opts.itemTimeoutMs;
    if (!timeoutMs || timeoutMs <= 0) {
      return worker(item, index);
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        worker(item, index),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error(`Task timed out after ${timeoutMs}ms`)),
            timeoutMs,
          );
        }),
      ]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const workers = Array.from({ length: limit }, async () => {
    while (true) {
      const idx = cursor++;
      if (idx >= items.length) break;
      results[idx] = await runItem(items[idx], idx);
    }
  });

  await Promise.all(workers);
  return results;
}
