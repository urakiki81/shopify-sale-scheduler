import { describe, expect, it } from "vitest";
import {
  buildStorefrontRulesPayload,
  extractCollectionIdsFromConfig,
} from "../app/lib/metafield-sync.server";

describe("Metafield Sync Payload Builder", () => {
  it("extracts collection GIDs from BOGO, Bulk, and exclusions", () => {
    const ids = extractCollectionIdsFromConfig({
      buyItems: [{ type: "collection", id: "gid://shopify/Collection/1" }],
      targets: [{ type: "collection", id: "gid://shopify/Collection/2" }],
      excludedCollectionIds: ["gid://shopify/Collection/3"],
    });
    expect(ids.sort()).toEqual([
      "gid://shopify/Collection/1",
      "gid://shopify/Collection/2",
      "gid://shopify/Collection/3",
    ]);
  });

  it("includes only non-paused, non-ended dynamic campaigns in metafield payload", () => {
    const now = new Date("2026-06-15T12:00:00Z");
    const payload = buildStorefrontRulesPayload({
      currencyCode: "USD",
      ianaTimezone: "America/New_York",
      now,
      collectionProductMap: {
        "gid://shopify/Collection/1": ["gid://shopify/Product/42"],
      },
      campaigns: [
        {
          id: "c1",
          saleCode: "wss_simple",
          name: "Simple Sale",
          discountType: "simple",
          status: "active",
          startsAt: new Date("2026-06-10T00:00:00Z"),
          endsAt: new Date("2026-06-20T00:00:00Z"),
          configJson: "{}",
        },
        {
          id: "c2",
          saleCode: "wss_bulk",
          name: "Active Bulk",
          discountType: "bulk_discount",
          status: "active",
          startsAt: new Date("2026-06-10T00:00:00Z"),
          endsAt: new Date("2026-06-20T00:00:00Z"),
          configJson: JSON.stringify({
            targets: [{ type: "collection", id: "gid://shopify/Collection/1" }],
            tiers: [{ minQty: 5, discount: 10 }],
          }),
        },
        {
          id: "c3",
          saleCode: "wss_ended",
          name: "Ended Spend",
          discountType: "total_spend",
          status: "ended",
          startsAt: new Date("2026-05-01T00:00:00Z"),
          endsAt: new Date("2026-05-10T00:00:00Z"),
          configJson: JSON.stringify({ threshold: 50, discountAmount: 10 }),
        },
      ],
    });

    expect(payload.rules).toHaveLength(1);
    expect(payload.rules[0].saleCode).toBe("wss_bulk");
    expect(payload.rules[0].resolvedCollectionProductIds).toEqual({
      "gid://shopify/Collection/1": ["gid://shopify/Product/42"],
    });
  });
});
