import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma, mockSyncCampaign, mockSyncMetafields } = vi.hoisted(() => ({
  mockPrisma: {
    campaign: {
      findMany: vi.fn(),
      update: vi.fn(),
      delete: vi.fn(),
    },
    orderAttribution: {
      count: vi.fn(),
    },
  },
  mockSyncCampaign: vi.fn(),
  mockSyncMetafields: vi.fn(),
}));

vi.mock("../app/db.server", () => ({
  default: mockPrisma,
}));

vi.mock("../app/lib/native-discounts.server", () => ({
  syncCampaignToShopifyDiscount: mockSyncCampaign,
}));

vi.mock("../app/lib/metafield-sync.server", () => ({
  syncShopMetafieldsAndDiscountFunction: mockSyncMetafields,
}));

import {
  isAppFunctionCampaign,
  reconcileShopifyDiscounts,
} from "../app/lib/discount-importer.server";

function makeAdminMock(existingNodeIds: Set<string>) {
  return {
    graphql: vi.fn(async (query: string, options?: { variables?: Record<string, unknown> }) => {
      if (query.includes("VerifyDiscountNodesExist")) {
        const ids = (options?.variables?.ids as string[]) ?? [];
        return {
          json: async () => ({
            data: {
              nodes: ids.map((id) =>
                existingNodeIds.has(id)
                  ? { id, __typename: "DiscountAutomaticNode" }
                  : null,
              ),
            },
          }),
        } as Response;
      }
      // ListShopifyDiscountNodesForImport -> empty (nothing extra to import)
      return {
        json: async () => ({
          data: { discountNodes: { nodes: [] } },
        }),
      } as Response;
    }),
  };
}

describe("isAppFunctionCampaign", () => {
  it("identifies Auto Sale, Free Gift, and Bulk Discount as app-function campaigns", () => {
    expect(
      isAppFunctionCampaign({
        discountType: "ai_create_sale",
        shopifyDiscountKind: "app_function",
        configJson: "{}",
      }),
    ).toBe(true);
    expect(
      isAppFunctionCampaign({
        discountType: "free_products",
        shopifyDiscountKind: null,
        configJson: "{}",
      }),
    ).toBe(true);
    expect(
      isAppFunctionCampaign({
        discountType: "bulk_discount",
        shopifyDiscountKind: null,
        configJson: "{}",
      }),
    ).toBe(true);
    expect(
      isAppFunctionCampaign({
        discountType: "simple",
        shopifyDiscountKind: "catalog_price",
        configJson: JSON.stringify({ deliveryMode: "catalog_price" }),
      }),
    ).toBe(false);
    expect(
      isAppFunctionCampaign({
        discountType: "total_spend",
        shopifyDiscountKind: "native_basic",
        configJson: "{}",
      }),
    ).toBe(false);
  });
});

describe("reconcileShopifyDiscounts", () => {
  const futureEnd = new Date(Date.now() + 7 * 24 * 3600_000);
  const pastStart = new Date(Date.now() - 24 * 3600_000);
  const pastEnd = new Date(Date.now() - 2 * 3600_000);

  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.campaign.update.mockResolvedValue({});
    mockPrisma.campaign.delete.mockResolvedValue({});
    mockPrisma.orderAttribution.count.mockResolvedValue(0);
    mockSyncMetafields.mockResolvedValue({ warnings: [] });
    mockSyncCampaign.mockImplementation(async (campaign: { id: string }) => ({
      shopifyDiscountId: `gid://shopify/DiscountAutomaticNode/new_${campaign.id}`,
      shopifyDiscountKind: "app_function",
      warnings: [],
    }));
  });

  it("recreates missing active app-function discounts (Auto Sale, Gift, Bulk) after reinstall + plan reactivation", async () => {
    const nativeCampaigns = Array.from({ length: 9 }, (_, i) => ({
      id: `native_${i + 1}`,
      shop: "review-store.myshopify.com",
      saleCode: `wss_n${i + 1}`,
      name: `Native Discount ${i + 1}`,
      discountType: "simple",
      status: "active",
      startsAt: pastStart,
      endsAt: futureEnd,
      configJson: "{}",
      shopifyDiscountId: `gid://shopify/DiscountAutomaticNode/native_${i + 1}`,
      shopifyDiscountKind: "native_basic",
      items: [],
    }));

    const missingAppFnCampaigns = [
      {
        id: "auto_sale",
        shop: "review-store.myshopify.com",
        saleCode: "wss_auto",
        name: "Auto Sale",
        discountType: "ai_create_sale",
        status: "active",
        startsAt: pastStart,
        endsAt: futureEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/dead_auto",
        shopifyDiscountKind: "app_function",
        items: [],
      },
      {
        id: "gift_r28",
        shop: "review-store.myshopify.com",
        saleCode: "wss_gift",
        name: "Sandbox Gift R28",
        discountType: "free_products",
        status: "active",
        startsAt: pastStart,
        endsAt: futureEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/dead_gift",
        shopifyDiscountKind: "app_function",
        items: [],
      },
      {
        id: "bulk_r28",
        shop: "review-store.myshopify.com",
        saleCode: "wss_bulk",
        name: "Sandbox Bulk R28",
        discountType: "bulk_discount",
        status: "active",
        startsAt: pastStart,
        endsAt: futureEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/dead_bulk",
        shopifyDiscountKind: "app_function",
        items: [],
      },
    ];

    mockPrisma.campaign.findMany.mockResolvedValue([
      ...nativeCampaigns,
      ...missingAppFnCampaigns,
    ]);

    const existingInShopify = new Set(
      nativeCampaigns.map((c) => c.shopifyDiscountId),
    );
    const admin = makeAdminMock(existingInShopify);

    const summary = await reconcileShopifyDiscounts(
      "review-store.myshopify.com",
      admin,
      { canCreateDiscounts: true },
    );

    expect(summary.unlinkedCount).toBe(3);
    expect(summary.recreatedCount).toBe(3);
    expect(summary.verifiedCount).toBe(12);
    expect(mockSyncCampaign).toHaveBeenCalledTimes(3);
    expect(
      mockSyncCampaign.mock.calls.map((call) => call[0].name),
    ).toEqual(["Auto Sale", "Sandbox Gift R28", "Sandbox Bulk R28"]);
    expect(mockSyncMetafields).toHaveBeenCalledTimes(1);
  });

  it("clears dead app-function GIDs without recreating when plan is not yet active or campaign has ended", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        id: "bulk_active",
        shop: "review-store.myshopify.com",
        saleCode: "wss_bulk",
        name: "Sandbox Bulk R28",
        discountType: "bulk_discount",
        status: "active",
        startsAt: pastStart,
        endsAt: futureEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/dead_bulk",
        shopifyDiscountKind: "app_function",
        items: [],
      },
      {
        id: "gift_ended",
        shop: "review-store.myshopify.com",
        saleCode: "wss_gift_old",
        name: "Ended Gift",
        discountType: "free_products",
        status: "active",
        startsAt: pastStart,
        endsAt: pastEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/dead_ended",
        shopifyDiscountKind: "app_function",
        items: [],
      },
    ]);

    const admin = makeAdminMock(new Set());

    const summary = await reconcileShopifyDiscounts(
      "review-store.myshopify.com",
      admin,
      { canCreateDiscounts: false },
    );

    expect(summary.unlinkedCount).toBe(2);
    expect(summary.recreatedCount).toBe(0);
    expect(summary.verifiedCount).toBe(0);
    expect(mockSyncCampaign).not.toHaveBeenCalled();
    expect(mockPrisma.campaign.update).toHaveBeenCalledWith({
      where: { id: "gift_ended" },
      data: { shopifyDiscountId: null, status: "ended" },
    });
  });

  it("cleans up native discounts deleted directly in Shopify Admin while uninstalled", async () => {
    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        id: "deleted_no_orders",
        shop: "review-store.myshopify.com",
        saleCode: "wss_del1",
        name: "Deleted Native Sale",
        discountType: "total_spend",
        status: "active",
        startsAt: pastStart,
        endsAt: futureEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/gone_1",
        shopifyDiscountKind: "native_basic",
        items: [],
      },
      {
        id: "deleted_with_orders",
        shop: "review-store.myshopify.com",
        saleCode: "wss_del2",
        name: "Historical Native Sale",
        discountType: "total_spend",
        status: "active",
        startsAt: pastStart,
        endsAt: futureEnd,
        configJson: "{}",
        shopifyDiscountId: "gid://shopify/DiscountAutomaticNode/gone_2",
        shopifyDiscountKind: "native_basic",
        items: [],
      },
    ]);

    mockPrisma.orderAttribution.count
      .mockResolvedValueOnce(0)
      .mockResolvedValueOnce(4);

    const admin = makeAdminMock(new Set());

    const summary = await reconcileShopifyDiscounts(
      "review-store.myshopify.com",
      admin,
      { canCreateDiscounts: true },
    );

    expect(summary.deletedCount).toBe(1);
    expect(summary.unlinkedCount).toBe(1);
    expect(mockPrisma.campaign.delete).toHaveBeenCalledWith({
      where: { id: "deleted_no_orders" },
    });
    expect(mockPrisma.campaign.update).toHaveBeenCalledWith({
      where: { id: "deleted_with_orders" },
      data: { shopifyDiscountId: null, status: "ended" },
    });
  });
});
