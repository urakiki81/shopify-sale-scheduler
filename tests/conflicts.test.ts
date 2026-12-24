import { describe, expect, it } from "vitest";
import { buildConflictMap, findCampaignConflicts } from "../app/lib/conflicts";
import type { CampaignDTO } from "../app/lib/types";

function makeCampaign(overrides: Partial<CampaignDTO>): CampaignDTO {
  return {
    id: overrides.id ?? "c1",
    shop: "test.myshopify.com",
    saleCode: overrides.saleCode ?? "wss_1",
    name: overrides.name ?? "Campaign 1",
    discountType: overrides.discountType ?? "simple",
    status: overrides.status ?? "scheduled",
    startsAt: overrides.startsAt ?? "2026-12-22T00:00:00.000Z",
    endsAt: overrides.endsAt ?? "2026-12-29T00:00:00.000Z",
    config: overrides.config ?? {},
    priceApplied: false,
    isAiGenerated: false,
    items: overrides.items ?? [],
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
}

describe("findCampaignConflicts & buildConflictMap", () => {
  it("flags high-severity double-discount risk on shared products when combining is enabled", () => {
    const existing = makeCampaign({
      id: "c1",
      name: "Winter Snowboard Sale",
      discountType: "simple",
      items: [
        {
          productId: "gid://shopify/Product/100",
          variantId: "gid://shopify/ProductVariant/101",
          productTitle: "Snowboard",
          regularPrice: 100,
          salePrice: 80,
        },
      ],
    });

    const conflicts = findCampaignConflicts(
      {
        id: "c2",
        discountType: "buy_x_for_y_discount",
        startsAt: "2026-12-24T00:00:00.000Z",
        endsAt: "2026-12-30T00:00:00.000Z",
        productIds: ["gid://shopify/Product/100"],
        combinesWithProductDiscounts: true,
      },
      [existing],
    );

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].severity).toBe("high");
    expect(conflicts[0].canStack).toBe(true);
    expect(conflicts[0].sharedProductCount).toBe(1);
  });

  it("downgrades to medium severity when combinations are disabled", () => {
    const existing = makeCampaign({
      id: "c1",
      name: "Order Discount",
      discountType: "total_spend",
      config: { combinesWithProductDiscounts: false },
    });

    const conflicts = findCampaignConflicts(
      {
        id: "c2",
        discountType: "simple",
        startsAt: "2026-12-23T00:00:00.000Z",
        endsAt: "2026-12-26T00:00:00.000Z",
        productIds: ["gid://shopify/Product/100"],
        combinesWithOrderDiscounts: false,
      },
      [existing],
    );

    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].severity).toBe("medium");
    expect(conflicts[0].canStack).toBe(false);
  });

  it("returns no conflicts when dates do not overlap or campaign is paused", () => {
    const c1 = makeCampaign({
      id: "c1",
      startsAt: "2026-12-22T00:00:00.000Z",
      endsAt: "2026-12-29T00:00:00.000Z",
      discountType: "total_spend",
    });
    const c2 = makeCampaign({
      id: "c2",
      startsAt: "2026-12-29T00:01:00.000Z",
      endsAt: "2027-01-05T00:01:00.000Z",
      discountType: "buy_x_for_y_discount",
    });
    const c3 = makeCampaign({
      id: "c3",
      status: "paused",
      startsAt: "2026-12-22T00:00:00.000Z",
      endsAt: "2026-12-29T00:00:00.000Z",
      discountType: "total_spend",
    });

    const map = buildConflictMap([c1, c2, c3]);
    expect(Object.keys(map)).toHaveLength(0);
  });
});
