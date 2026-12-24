import crypto from "node:crypto";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import {
  reconcileShopSales,
  type SchedulerRunSummary,
} from "../lib/price-scheduler.server";
import { runWithConcurrency } from "../lib/scale.server";
import { unauthenticated } from "../shopify.server";

function verifyBearerSecret(token: string, secret: string): boolean {
  const a = Buffer.from(token);
  const b = Buffer.from(secret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * High-scale multi-tenant scheduler endpoint built for 200 -> 5,000+ installed stores.
 *
 * Trigger every 5-10 minutes with `Authorization: Bearer <CRON_SECRET>`.
 * Optional query parameters:
 * - `limit` (1..500, default 150): max shops reconciled per tick
 * - `concurrency` (1..15, default 6): parallel worker pool size
 * - `force=1`: reconcile all installed shops (up to `limit`), even idle ones
 *
 * By default, only shops with pending campaign transitions, active catalog prices
 * needing restoration, unsynced native discounts, or a stale (>24h) health sync
 * are processed — keeping latency low and avoiding unnecessary Shopify API calls.
 */
async function runAllShops(request: Request) {
  const startedAt = Date.now();
  const secret = process.env.CRON_SECRET?.trim();
  const authHeader = request.headers.get("authorization") || "";
  const token = authHeader.replace(/^Bearer\s+/i, "").trim();

  if (!secret || !token || !verifyBearerSecret(token, secret)) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const limit = Math.min(
    500,
    Math.max(1, Number(url.searchParams.get("limit") || 150)),
  );
  const concurrency = Math.min(
    15,
    Math.max(1, Number(url.searchParams.get("concurrency") || 6)),
  );
  const forceFullSweep = url.searchParams.get("force") === "1";

  const now = new Date();
  const staleCutoff = new Date(now.getTime() - 24 * 3600_000);

  // All shops with valid offline sessions
  const offlineSessions = await prisma.session.findMany({
    where: { isOnline: false },
    select: { shop: true },
    distinct: ["shop"],
  });
  const installedSet = new Set(offlineSessions.map((s) => s.shop));
  const totalInstalledShops = installedSet.size;

  let targetShops: string[] = [];

  if (forceFullSweep) {
    targetShops = Array.from(installedSet).slice(0, limit);
  } else {
    // 1. Prioritize shops with actual campaign transitions / price work due RIGHT NOW
    const [dueCampaignShops, staleHealthShops] = await Promise.all([
      prisma.campaign.findMany({
        where: {
          OR: [
            // Scheduled campaign whose start window has arrived
            { status: "scheduled", startsAt: { lte: now } },
            // Active campaign whose end window has passed
            { status: "active", endsAt: { lt: now } },
            // Applied catalog prices that should be restored (ended, paused, or future)
            {
              priceApplied: true,
              OR: [
                { status: "paused" },
                { endsAt: { lt: now } },
                { startsAt: { gt: now } },
              ],
            },
            // Active or upcoming campaign missing its native Shopify Discount link
            {
              shopifyDiscountId: null,
              status: { not: "paused" },
              endsAt: { gte: now },
            },
          ],
        },
        select: { shop: true },
        distinct: ["shop"],
      }),
      // 2. Rolling daily health sweep for idle shops (oldest lastCronRunAt first)
      prisma.shopSettings.findMany({
        where: {
          OR: [
            { lastCronRunAt: null },
            { lastCronRunAt: { lt: staleCutoff } },
          ],
        },
        select: { shop: true },
        orderBy: { lastCronRunAt: "asc" },
        take: Math.max(10, Math.floor(limit * 0.2)),
      }),
    ]);

    const prioritized = new Set<string>();
    for (const row of dueCampaignShops) {
      if (installedSet.has(row.shop)) prioritized.add(row.shop);
    }
    for (const row of staleHealthShops) {
      if (prioritized.size >= limit) break;
      if (installedSet.has(row.shop)) prioritized.add(row.shop);
    }

    targetShops = Array.from(prioritized).slice(0, limit);
  }

  const SHOP_TIMEOUT_MS = 25_000;

  const results = await runWithConcurrency<string, SchedulerRunSummary>(
    targetShops,
    concurrency,
    async (shop) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        return await Promise.race([
          (async () => {
            const { admin } = await unauthenticated.admin(shop);
            return reconcileShopSales(shop, admin);
          })(),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () =>
                reject(
                  new Error(`Reconciliation timed out after ${SHOP_TIMEOUT_MS}ms`),
                ),
              SHOP_TIMEOUT_MS,
            );
          }),
        ]);
      } catch (err) {
        return {
          shop,
          activatedCampaigns: 0,
          restoredCampaigns: 0,
          variantsUpdated: 0,
          variantsRestored: 0,
          errors: [err instanceof Error ? err.message : String(err)],
        };
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  );

  const failed = results.filter((r) => r.errors.length > 0).length;

  return Response.json(
    {
      ok: true,
      ranAt: now.toISOString(),
      durationMs: Date.now() - startedAt,
      totalInstalledShops,
      candidateShops: targetShops.length,
      shopsProcessed: results.length,
      succeeded: results.length - failed,
      failed,
      concurrency,
      forceFullSweep,
      results,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  return runAllShops(request);
};

export const action = async ({ request }: ActionFunctionArgs) => {
  return runAllShops(request);
};
