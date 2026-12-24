import { describe, expect, it, vi } from "vitest";
import {
  createRetryingAdminClient,
  runWithConcurrency,
  withShopifyRetry,
} from "../app/lib/scale.server";

describe("High-scale multi-tenant utilities", () => {
  it("runs tasks with bounded concurrency and preserves output order", async () => {
    let active = 0;
    let peakActive = 0;

    const items = [1, 2, 3, 4, 5, 6, 7, 8];
    const results = await runWithConcurrency(items, 3, async (n) => {
      active += 1;
      peakActive = Math.max(peakActive, active);
      await new Promise((r) => setTimeout(r, 15));
      active -= 1;
      return n * 10;
    });

    expect(peakActive).toBeLessThanOrEqual(3);
    expect(peakActive).toBeGreaterThanOrEqual(2);
    expect(results).toEqual([10, 20, 30, 40, 50, 60, 70, 80]);
  });

  it("enforces per-item timeout so one stalled shop cannot block the batch", async () => {
    await expect(
      runWithConcurrency(
        ["slow-shop"],
        1,
        async () => {
          await new Promise((r) => setTimeout(r, 120));
          return "done";
        },
        { itemTimeoutMs: 25 },
      ),
    ).rejects.toThrow(/timed out/i);
  });

  it("retries transient Shopify 429 and GraphQL THROTTLED responses", async () => {
    const mockGraphql = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ errors: "rate limited" }), {
          status: 429,
          headers: { "retry-after": "0" },
        }),
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ data: { shop: { name: "OtterWP" } } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );

    const client = createRetryingAdminClient(
      { graphql: mockGraphql },
      { maxRetries: 3, baseDelayMs: 5, maxDelayMs: 20 },
    );

    const res = await client.graphql("{ shop { name } }");
    const json = (await res.json()) as { data?: { shop?: { name?: string } } };

    expect(mockGraphql).toHaveBeenCalledTimes(3);
    expect(json.data?.shop?.name).toBe("OtterWP");
  });

  it("does not retry permanent non-transient errors", async () => {
    const fn = vi.fn().mockRejectedValue(new Error("Invalid product GID"));

    await expect(
      withShopifyRetry(fn, { maxRetries: 3, baseDelayMs: 5 }),
    ).rejects.toThrow("Invalid product GID");
    expect(fn).toHaveBeenCalledTimes(1);
  });
});
