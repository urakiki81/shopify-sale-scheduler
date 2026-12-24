import { describe, expect, it } from "vitest";
import {
  evaluateCartLineAndOrderDiscounts,
  evaluateDeliveryDiscounts,
} from "../extensions/sale-scheduler-discounts/src/rules_evaluator.js";

function makeInput(rules: unknown[], lines: unknown[], date = "2026-06-15") {
  return {
    cart: {
      lines,
      deliveryGroups: [{ id: "dg_1" }],
    },
    shop: { localTime: { date } },
    discount: {
      discountClasses: ["PRODUCT", "ORDER", "SHIPPING"],
      metafield: {
        value: JSON.stringify({ version: 1, rules }),
      },
    },
  };
}

function makeLine(
  id: string,
  productId: string,
  variantId: string,
  quantity: number,
  unitPrice: number,
) {
  return {
    id,
    quantity,
    cost: {
      amountPerQuantity: { amount: unitPrice.toFixed(2) },
      subtotalAmount: { amount: (unitPrice * quantity).toFixed(2) },
    },
    merchandise: {
      __typename: "ProductVariant",
      id: variantId,
      product: { id: productId },
    },
  };
}

describe("Unified Shopify Discount Function Evaluator", () => {
  it("applies Total Spend order discount while respecting excluded products", () => {
    const rule = {
      id: "r1",
      saleCode: "wss_spend",
      name: "Summer Spend",
      discountType: "total_spend",
      startsAt: "2026-06-01T00:00:00Z",
      endsAt: "2026-06-30T23:59:59Z",
      config: {
        threshold: 100,
        discountAmount: 15,
        amountType: "percentage",
        excludedProductIds: ["gid://shopify/Product/999"],
      },
    };

    // Excluded product ($80) + regular ($40) => eligible subtotal $40 (< $100)
    const below = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [
          makeLine("l1", "gid://shopify/Product/999", "gid://shopify/ProductVariant/9991", 1, 80),
          makeLine("l2", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 1, 40),
        ],
      ),
    );
    expect(below.operations).toHaveLength(0);

    // Regular ($120) => qualifies
    const qualified = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [makeLine("l2", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 3, 40)],
      ),
    );
    expect(qualified.operations).toHaveLength(1);
    expect(qualified.operations[0].orderDiscountsAdd?.candidates[0].value).toEqual({
      percentage: { value: 15 },
    });
  });

  it("applies Free Gift 100% discount when non-gift spend meets threshold", () => {
    const rule = {
      id: "r2",
      saleCode: "wss_gift",
      name: "Free Beanie",
      discountType: "free_products",
      startsAt: "2026-06-01T00:00:00Z",
      endsAt: "2026-06-30T23:59:59Z",
      config: {
        threshold: 50,
        giftVariantId: "gid://shopify/ProductVariant/55",
      },
    };

    const res = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [
          makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 1, 60),
          makeLine("l2", "gid://shopify/Product/5", "gid://shopify/ProductVariant/55", 1, 20),
        ],
      ),
    );
    expect(res.operations[0].productDiscountsAdd?.candidates[0]).toMatchObject({
      targets: [{ cartLine: { id: "l2", quantity: 1 } }],
      value: { percentage: { value: 100 } },
    });
  });

  it("selects highest Bulk / Tiered volume discount across a resolved collection", () => {
    const rule = {
      id: "r3",
      saleCode: "wss_bulk",
      name: "Camping Bulk",
      discountType: "bulk_discount",
      startsAt: "2026-06-01T00:00:00Z",
      endsAt: "2026-06-30T23:59:59Z",
      config: {
        targets: [{ type: "collection", id: "gid://shopify/Collection/10" }],
        tiers: [
          { minQty: 5, discount: 5 },
          { minQty: 10, discount: 10 },
          { minQty: 15, discount: 15 },
        ],
        appliesTo: "qualifying",
      },
      resolvedCollectionProductIds: {
        "gid://shopify/Collection/10": [
          "gid://shopify/Product/1",
          "gid://shopify/Product/2",
        ],
      },
    };

    const res = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [
          makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 6, 10),
          makeLine("l2", "gid://shopify/Product/2", "gid://shopify/ProductVariant/22", 6, 10),
        ],
      ),
    );
    // 12 total items => 10% tier
    expect(res.operations[0].productDiscountsAdd?.candidates[0].value).toEqual({
      percentage: { value: 10 },
    });
  });

  it("respects specific selected variantIds on Bulk product targets", () => {
    const rule = {
      id: "r3b",
      saleCode: "wss_bulk_var",
      name: "Selected Variant Bulk",
      discountType: "bulk_discount",
      startsAt: "2026-06-01T00:00:00Z",
      endsAt: "2026-06-30T23:59:59Z",
      config: {
        targets: [
          {
            type: "product",
            id: "gid://shopify/Product/1",
            variantIds: ["gid://shopify/ProductVariant/11"],
          },
        ],
        tiers: [{ minQty: 3, discount: 15 }],
        appliesTo: "qualifying",
      },
    };

    const res = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [
          makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 3, 20),
          makeLine("l2", "gid://shopify/Product/1", "gid://shopify/ProductVariant/12", 2, 20),
        ],
      ),
    );
    expect(res.operations[0].productDiscountsAdd?.candidates[0]).toMatchObject({
      targets: [{ cartLine: { id: "l1" } }],
      value: { percentage: { value: 15 } },
    });
  });

  it("scales BOGO reward quantities across multiple qualifying sets", () => {
    const rule = {
      id: "r4",
      saleCode: "wss_bogo",
      name: "Buy 2 Tees Get 1 Cap 50% Off",
      discountType: "buy_x_for_y_discount",
      startsAt: "2026-06-01T00:00:00Z",
      endsAt: "2026-06-30T23:59:59Z",
      config: {
        buyItems: [{ type: "product", id: "gid://shopify/Product/1", qty: 2 }],
        getItems: [{ type: "product", id: "gid://shopify/Product/2", qty: 1 }],
        discountPercentage: 50,
      },
    };

    const res = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [
          makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 4, 25),
          makeLine("l2", "gid://shopify/Product/2", "gid://shopify/ProductVariant/22", 3, 20),
        ],
      ),
    );
    // 4 tees unlocks 2 caps at 50% off (out of 3 in cart)
    expect(res.operations[0].productDiscountsAdd?.candidates[0]).toMatchObject({
      targets: [{ cartLine: { id: "l2", quantity: 2 } }],
      value: { percentage: { value: 50 } },
    });
  });

  it("applies Bundle fixed_price discount accurately", () => {
    const rule = {
      id: "r5",
      saleCode: "wss_bundle",
      name: "Tee + Cap for $35",
      discountType: "bundle",
      startsAt: "2026-06-01T00:00:00Z",
      endsAt: "2026-06-30T23:59:59Z",
      config: {
        items: [
          { productId: "gid://shopify/Product/1", qty: 1 },
          { productId: "gid://shopify/Product/2", qty: 1 },
        ],
        pricingMode: "fixed_price",
        discountValue: 35,
      },
    };

    // Regular total = $30 + $20 = $50; fixed bundle price = $35 => $15 off
    const res = evaluateCartLineAndOrderDiscounts(
      makeInput(
        [rule],
        [
          makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 1, 30),
          makeLine("l2", "gid://shopify/Product/2", "gid://shopify/ProductVariant/22", 1, 20),
        ],
      ),
    );
    expect(res.operations[0].productDiscountsAdd?.candidates[0].value).toEqual({
      fixedAmount: { amount: "15.00", appliesToEachItem: false },
    });
  });

  it("applies Free Shipping threshold and skips expired/future rules", () => {
    const rule = {
      id: "r6",
      saleCode: "wss_ship",
      name: "Free Shipping $50+",
      discountType: "free_shipping",
      startsAt: "2026-06-10T00:00:00Z",
      endsAt: "2026-06-20T23:59:59Z",
      config: { threshold: 50 },
    };

    const active = evaluateDeliveryDiscounts(
      makeInput(
        [rule],
        [makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 1, 60)],
        "2026-06-15",
      ),
    );
    expect(active.operations[0].deliveryDiscountsAdd.candidates[0].value).toEqual({
      percentage: { value: 100 },
    });

    // Outside schedule window -> 0 operations
    const expired = evaluateDeliveryDiscounts(
      makeInput(
        [rule],
        [makeLine("l1", "gid://shopify/Product/1", "gid://shopify/ProductVariant/11", 1, 60)],
        "2026-06-25",
      ),
    );
    expect(expired.operations).toHaveLength(0);
  });
});
