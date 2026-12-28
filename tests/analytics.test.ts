import { beforeEach, describe, expect, it, vi } from "vitest";

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    campaign: {
      findMany: vi.fn(),
    },
    orderAttribution: {
      upsert: vi.fn(),
      updateMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}));

vi.mock("../app/db.server", () => ({
  default: mockPrisma,
}));

import {
  aggregateDeduplicatedOrders,
  findMatchingDiscountAppIndices,
  recordOrderAttribution,
  type ShopifyOrderWebhookPayload,
} from "../app/lib/analytics.server";

describe("aggregateDeduplicatedOrders", () => {
  it("deduplicates legacy multi-campaign attribution rows for the same order (reviewer $63.63 / 4 units case)", () => {
    const orderDate = new Date("2026-12-27T15:00:00.000Z");
    const legacyProducts = JSON.stringify([
      {
        productId: "gid://shopify/Product/1",
        variantId: "gid://shopify/ProductVariant/11",
        title: "Snowboard",
        quantity: 4,
        revenue: 79.54, // legacy rows stored pre-discount gross in productsJson
      },
    ]);

    const rows = [
      {
        orderId: "gid://shopify/Order/999",
        campaignId: "camp_1",
        revenue: 63.63,
        discountTotal: 15.91,
        itemsCount: 4,
        productsJson: legacyProducts,
        orderCreatedAt: orderDate,
      },
      {
        orderId: "gid://shopify/Order/999",
        campaignId: "camp_2",
        revenue: 63.63,
        discountTotal: 15.91,
        itemsCount: 4,
        productsJson: legacyProducts,
        orderCreatedAt: orderDate,
      },
      {
        orderId: "gid://shopify/Order/999",
        campaignId: "camp_3",
        revenue: 63.63,
        discountTotal: 15.91,
        itemsCount: 4,
        productsJson: legacyProducts,
        orderCreatedAt: orderDate,
      },
    ];

    const deduped = aggregateDeduplicatedOrders(rows);
    expect(deduped).toHaveLength(1);
    expect(deduped[0].revenue).toBe(63.63);
    expect(deduped[0].itemsCount).toBe(4);
    expect(deduped[0].discount).toBe(15.91);
    expect(deduped[0].products).toHaveLength(1);
    expect(deduped[0].products[0].quantity).toBe(4);
  });

  it("deduplicates revenue & units while summing distinct v2 discounts when Product Sale + Free Shipping combine", () => {
    const orderDate = new Date("2026-12-27T15:00:00.000Z");
    const v2Products = JSON.stringify([
      {
        v: 2,
        lineKey: "line:1001",
        productId: "gid://shopify/Product/1",
        variantId: "gid://shopify/ProductVariant/11",
        title: "Snowboard",
        quantity: 4,
        revenue: 63.63,
        orderSubtotal: 63.63,
      },
    ]);

    const deduped = aggregateDeduplicatedOrders([
      {
        orderId: "gid://shopify/Order/500",
        campaignId: "camp_product",
        revenue: 63.63,
        discountTotal: 15.91,
        itemsCount: 4,
        productsJson: v2Products,
        orderCreatedAt: orderDate,
      },
      {
        orderId: "gid://shopify/Order/500",
        campaignId: "camp_shipping",
        revenue: 63.63,
        discountTotal: 10.0,
        itemsCount: 4,
        productsJson: v2Products,
        orderCreatedAt: orderDate,
      },
    ]);

    expect(deduped).toHaveLength(1);
    expect(deduped[0].revenue).toBe(63.63);
    expect(deduped[0].itemsCount).toBe(4);
    expect(deduped[0].discount).toBe(25.91);
  });

  it("sums disjoint line items accurately when two product campaigns apply to different items in the same order", () => {
    const orderDate = new Date("2026-12-27T15:00:00.000Z");

    const deduped = aggregateDeduplicatedOrders([
      {
        orderId: "gid://shopify/Order/501",
        campaignId: "camp_shirts",
        revenue: 40.0,
        discountTotal: 10.0,
        itemsCount: 2,
        productsJson: JSON.stringify([
          {
            v: 2,
            lineKey: "line:1",
            productId: "gid://shopify/Product/1",
            variantId: "gid://shopify/ProductVariant/1",
            title: "Shirt",
            quantity: 2,
            revenue: 40.0,
            orderSubtotal: 63.63,
          },
        ]),
        orderCreatedAt: orderDate,
      },
      {
        orderId: "gid://shopify/Order/501",
        campaignId: "camp_hats",
        revenue: 23.63,
        discountTotal: 5.0,
        itemsCount: 2,
        productsJson: JSON.stringify([
          {
            v: 2,
            lineKey: "line:2",
            productId: "gid://shopify/Product/2",
            variantId: "gid://shopify/ProductVariant/2",
            title: "Hat",
            quantity: 2,
            revenue: 23.63,
            orderSubtotal: 63.63,
          },
        ]),
        orderCreatedAt: orderDate,
      },
    ]);

    expect(deduped).toHaveLength(1);
    expect(deduped[0].revenue).toBe(63.63);
    expect(deduped[0].itemsCount).toBe(4);
    expect(deduped[0].discount).toBe(15.0);
  });
});

describe("findMatchingDiscountAppIndices", () => {
  it("distinguishes numbered automatic titles like 'Flash Sale' vs 'Flash Sale (2)'", () => {
    const apps = [
      { type: "automatic", title: "Flash Sale (2)", target_type: "line_item" },
    ];
    const allNames = new Set(["flash sale", "flash sale (2)"]);

    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Flash Sale", discountType: "simple" },
          {},
          apps,
          allNames,
        ),
      ),
    ).toEqual([]);

    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Flash Sale (2)", discountType: "simple" },
          {},
          apps,
          allNames,
        ),
      ),
    ).toEqual([0]);
  });

  it("matches Shopify Function candidate messages without false-matching unrelated campaigns", () => {
    const apps = [
      {
        type: "automatic",
        title: "Bulk Winter Tiers (15% off 3+ items)",
        target_type: "line_item",
      },
    ];
    const allNames = new Set(["bulk winter tiers", "other bulk sale"]);

    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Bulk Winter Tiers", discountType: "bulk_discount" },
          {},
          apps,
          allNames,
        ),
      ),
    ).toEqual([0]);

    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Other Bulk Sale", discountType: "bulk_discount" },
          {},
          apps,
          allNames,
        ),
      ),
    ).toEqual([]);
  });

  it("matches discount codes strictly by code and respects shipping vs line_item target_type", () => {
    const apps = [
      { type: "discount_code", code: "SAVE20", target_type: "line_item" },
      { type: "automatic", title: "Free Shipping Weekend", target_type: "shipping_line" },
    ];
    const allNames = new Set(["code sale", "free shipping weekend"]);

    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Code Sale", discountType: "simple" },
          { discountMethod: "code", discountCode: "save20" },
          apps,
          allNames,
        ),
      ),
    ).toEqual([0]);

    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Free Shipping Weekend", discountType: "free_shipping" },
          {},
          apps,
          allNames,
        ),
      ),
    ).toEqual([1]);

    // Automatic non-shipping campaign must not match shipping_line or discount_code
    expect(
      Array.from(
        findMatchingDiscountAppIndices(
          { name: "Free Shipping Weekend", discountType: "total_spend" },
          {},
          apps,
          allNames,
        ),
      ),
    ).toEqual([]);
  });
});

describe("recordOrderAttribution", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.orderAttribution.upsert.mockResolvedValue({});
    mockPrisma.orderAttribution.deleteMany.mockResolvedValue({ count: 0 });
    mockPrisma.orderAttribution.updateMany.mockResolvedValue({ count: 0 });
  });

  it("attributes a $63.63 / 4-unit order ONLY to the campaign whose discount actually applied and uses net revenue", async () => {
    const now = new Date("2026-12-27T15:00:00.000Z");
    const startsAt = new Date("2026-12-26T00:00:00.000Z");
    const endsAt = new Date("2026-12-30T00:00:00.000Z");

    mockPrisma.campaign.findMany.mockResolvedValue([
      {
        id: "camp_simple_applied",
        shop: "review-store.myshopify.com",
        name: "Winter Flash Sale",
        discountType: "simple",
        status: "active",
        startsAt,
        endsAt,
        priceApplied: false,
        configJson: JSON.stringify({
          deliveryMode: "native_discount",
          discountMethod: "automatic",
          discountMode: "percentage",
          discountValue: 20,
        }),
        items: [
          {
            productId: "gid://shopify/Product/10",
            variantId: "gid://shopify/ProductVariant/100",
            productTitle: "Snowboard",
            regularPrice: 19.885,
            salePrice: 15.9075,
          },
        ],
      },
      {
        id: "camp_order_unapplied",
        shop: "review-store.myshopify.com",
        name: "Spend $50 Save 10%",
        discountType: "total_spend",
        status: "active",
        startsAt,
        endsAt,
        priceApplied: false,
        configJson: JSON.stringify({ threshold: 50, discountAmount: 10 }),
        items: [],
      },
      {
        id: "camp_shipping_unapplied",
        shop: "review-store.myshopify.com",
        name: "Free Shipping $25+",
        discountType: "free_shipping",
        status: "active",
        startsAt,
        endsAt,
        priceApplied: false,
        configJson: JSON.stringify({ threshold: 25 }),
        items: [],
      },
    ]);

    const payload: ShopifyOrderWebhookPayload = {
      id: 777,
      admin_graphql_api_id: "gid://shopify/Order/777",
      name: "#1001",
      created_at: now.toISOString(),
      currency: "USD",
      financial_status: "paid",
      subtotal_price: "63.63",
      current_subtotal_price: "63.63",
      total_price: "63.63",
      total_discounts: "15.91",
      discount_applications: [
        {
          type: "automatic",
          title: "Winter Flash Sale",
          target_type: "line_item",
        },
      ],
      line_items: [
        {
          id: 5001,
          product_id: 10,
          variant_id: 100,
          title: "Snowboard",
          quantity: 4,
          current_quantity: 4,
          price: "19.885",
          discount_allocations: [
            { amount: "15.91", discount_application_index: 0 },
          ],
        },
      ],
    };

    const count = await recordOrderAttribution(
      "review-store.myshopify.com",
      payload,
    );

    expect(count).toBe(1);
    expect(mockPrisma.orderAttribution.upsert).toHaveBeenCalledTimes(1);

    const upsertArg = mockPrisma.orderAttribution.upsert.mock.calls[0][0];
    expect(upsertArg.create.campaignId).toBe("camp_simple_applied");
    expect(upsertArg.create.revenue).toBe(63.63);
    expect(upsertArg.create.discountTotal).toBe(15.91);
    expect(upsertArg.create.itemsCount).toBe(4);

    // Prunes any previously mis-attributed rows for other campaigns on this order
    expect(mockPrisma.orderAttribution.deleteMany).toHaveBeenCalledWith({
      where: {
        shop: "review-store.myshopify.com",
        orderId: "gid://shopify/Order/777",
        campaignId: { notIn: ["camp_simple_applied"] },
      },
    });
  });
});
