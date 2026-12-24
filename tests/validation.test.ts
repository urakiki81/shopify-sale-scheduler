import { describe, expect, it } from "vitest";
import { decryptSecret, encryptSecret, maskSecret } from "../app/lib/crypto.server";
import { detectUniformSimpleDiscount } from "../app/lib/native-discounts.server";
import {
  calculateBulkSalePrice,
  findSimpleSaleConflicts,
  normalizeBulkTiers,
  validateDateRange,
} from "../app/lib/validation.server";

describe("Validation & Conflict Detection", () => {
  it("validates date ranges accurately", () => {
    const ok = validateDateRange(
      "2026-05-01T00:00:00Z",
      "2026-05-07T23:59:59Z",
    );
    expect(ok.valid).toBe(true);

    const bad = validateDateRange(
      "2026-05-10T00:00:00Z",
      "2026-05-07T00:00:00Z",
    );
    expect(bad.valid).toBe(false);
  });

  it("detects overlapping simple sales for shared variants and allows non-overlapping", () => {
    const existing = [
      {
        id: "camp_1",
        name: "Spring Sale",
        saleCode: "wss_spring",
        discountType: "simple",
        status: "scheduled",
        startsAt: new Date("2026-05-01T00:00:00Z"),
        endsAt: new Date("2026-05-10T00:00:00Z"),
        items: [{ variantId: "gid://shopify/ProductVariant/101" }],
      },
    ];

    const conflicts = findSimpleSaleConflicts(
      {
        startsAt: new Date("2026-05-08T00:00:00Z"),
        endsAt: new Date("2026-05-15T00:00:00Z"),
      },
      ["gid://shopify/ProductVariant/101"],
      existing,
    );
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].saleCode).toBe("wss_spring");

    const noConflict = findSimpleSaleConflicts(
      {
        startsAt: new Date("2026-05-11T00:00:00Z"),
        endsAt: new Date("2026-05-18T00:00:00Z"),
      },
      ["gid://shopify/ProductVariant/101"],
      existing,
    );
    expect(noConflict).toHaveLength(0);
  });

  it("computes bulk sale prices for percentage, fixed_off, and set_price", () => {
    expect(calculateBulkSalePrice(100, "percentage", 20)).toBe(80);
    expect(calculateBulkSalePrice(49.99, "fixed_off", 10)).toBe(39.99);
    expect(calculateBulkSalePrice(85, "set_price", 29.95)).toBe(29.95);
    expect(calculateBulkSalePrice(15, "fixed_off", 50)).toBe(0);
  });

  it("normalizes and sorts bulk discount tiers ascending", () => {
    const normalized = normalizeBulkTiers([
      { minQty: 15, discount: 15 },
      { minQty: 5, discount: 5 },
      { minQty: 10, discount: 10 },
      { minQty: 0, discount: 20 },
    ]);
    expect(normalized).toEqual([
      { minQty: 5, discount: 5 },
      { minQty: 10, discount: 10 },
      { minQty: 15, discount: 15 },
    ]);
  });

  it("encrypts, decrypts, and masks BYOK AI API keys cleanly", () => {
    const secret = "sk-proj-test-key-1234567890abcdef";
    const enc = encryptSecret(secret);
    expect(enc).not.toContain(secret);
    expect(decryptSecret(enc)).toBe(secret);
    expect(maskSecret(secret)).toMatch(/^sk-p•+cdef$/);
  });

  it("detects uniform percentage, fixed-off, and custom per-variant simple sales", () => {
    expect(
      detectUniformSimpleDiscount(
        [
          { regularPrice: 100, salePrice: 80 },
          { regularPrice: 50, salePrice: 40 },
        ],
        { discountMode: "percentage", discountValue: 20 },
      ),
    ).toEqual({ kind: "percentage", value: 20 });

    expect(
      detectUniformSimpleDiscount(
        [
          { regularPrice: 100, salePrice: 90 },
          { regularPrice: 50, salePrice: 40 },
        ],
        { discountMode: "fixed_off", discountValue: 10 },
      ),
    ).toEqual({ kind: "fixed_off", value: 10 });

    expect(
      detectUniformSimpleDiscount(
        [
          { regularPrice: 100, salePrice: 75 },
          { regularPrice: 50, salePrice: 42 },
        ],
        {},
      ),
    ).toEqual({ kind: "custom_per_variant" });
  });
});
