import type { BulkTier, DiscountType, SimpleSaleItemInput } from "./types";

export interface DateRange {
  startsAt: Date;
  endsAt: Date;
}

export interface ConflictDetail {
  campaignId: string;
  campaignName: string;
  saleCode: string;
  startsAt: string;
  endsAt: string;
  conflictingVariantIds: string[];
}

/**
 * Checks whether two date ranges overlap.
 */
export function dateRangesOverlap(a: DateRange, b: DateRange): boolean {
  return a.startsAt < b.endsAt && b.startsAt < a.endsAt;
}

/**
 * Validates start and end dates and returns parsed Date objects.
 */
export function validateDateRange(
  startsAtRaw: string,
  endsAtRaw: string,
): { valid: true; startsAt: Date; endsAt: Date } | { valid: false; error: string } {
  const startsAt = new Date(startsAtRaw);
  const endsAt = new Date(endsAtRaw);
  if (Number.isNaN(startsAt.getTime())) {
    return { valid: false, error: "Invalid start date/time." };
  }
  if (Number.isNaN(endsAt.getTime())) {
    return { valid: false, error: "Invalid end date/time." };
  }
  if (endsAt <= startsAt) {
    return { valid: false, error: "End date/time must be after start date/time." };
  }
  return { valid: true, startsAt, endsAt };
}

/**
 * Detects overlapping Simple / Auto-Create Sales for the same Shopify variants
 * so scheduled catalog price mutations never overwrite each other.
 */
export function findSimpleSaleConflicts(
  candidateRange: DateRange,
  candidateVariantIds: string[],
  existingCampaigns: Array<{
    id: string;
    name: string;
    saleCode: string;
    discountType: string;
    status: string;
    startsAt: Date;
    endsAt: Date;
    items: Array<{ variantId: string }>;
  }>,
  excludeCampaignId?: string,
): ConflictDetail[] {
  if (candidateVariantIds.length === 0) return [];
  const candidateSet = new Set(candidateVariantIds);
  const conflicts: ConflictDetail[] = [];

  for (const existing of existingCampaigns) {
    if (excludeCampaignId && existing.id === excludeCampaignId) continue;
    if (existing.status === "paused") continue;
    if (
      existing.discountType !== "simple" &&
      existing.discountType !== "ai_create_sale"
    ) {
      continue;
    }
    if (
      !dateRangesOverlap(candidateRange, {
        startsAt: existing.startsAt,
        endsAt: existing.endsAt,
      })
    ) {
      continue;
    }

    const overlappingVariants = existing.items
      .map((i) => i.variantId)
      .filter((vid) => candidateSet.has(vid));

    if (overlappingVariants.length > 0) {
      conflicts.push({
        campaignId: existing.id,
        campaignName: existing.name,
        saleCode: existing.saleCode,
        startsAt: existing.startsAt.toISOString(),
        endsAt: existing.endsAt.toISOString(),
        conflictingVariantIds: overlappingVariants,
      });
    }
  }

  return conflicts;
}

/**
 * Bulk pricing calculator mirroring WooCommerce's bulk update tool:
 * - percentage: X% off regular price
 * - fixed_off: $X off regular price
 * - set_price: set exact fixed sale price
 */
export function calculateBulkSalePrice(
  regularPrice: number,
  mode: "percentage" | "fixed_off" | "set_price",
  value: number,
): number {
  if (regularPrice <= 0 || value < 0) return Math.max(0, regularPrice);
  let computed = regularPrice;
  if (mode === "percentage") {
    const pct = Math.min(100, Math.max(0, value));
    computed = regularPrice * (1 - pct / 100);
  } else if (mode === "fixed_off") {
    computed = Math.max(0, regularPrice - value);
  } else if (mode === "set_price") {
    computed = Math.max(0, value);
  }
  return Math.round(computed * 100) / 100;
}

/**
 * Sanitizes and sorts bulk discount tiers ascending by minQty.
 */
export function normalizeBulkTiers(tiers: BulkTier[]): BulkTier[] {
  const map = new Map<number, number>();
  for (const tier of tiers) {
    const minQty = Math.floor(Number(tier.minQty));
    const discount = Number(tier.discount);
    if (minQty >= 1 && discount > 0) {
      map.set(minQty, Math.min(100, Math.max(0.01, Math.round(discount * 100) / 100)));
    }
  }
  return Array.from(map.entries())
    .map(([minQty, discount]) => ({ minQty, discount }))
    .sort((a, b) => a.minQty - b.minQty);
}

/**
 * Validates simple sale line items.
 */
export function validateSimpleSaleItems(
  items: SimpleSaleItemInput[],
): { valid: true } | { valid: false; error: string } {
  if (!items || items.length === 0) {
    return { valid: false, error: "Select at least one product or variant." };
  }
  for (const item of items) {
    if (!item.variantId || !item.productId) {
      return { valid: false, error: "Each item must include productId and variantId." };
    }
    if (Number.isNaN(item.salePrice) || item.salePrice < 0) {
      return { valid: false, error: `Invalid sale price for ${item.productTitle}.` };
    }
  }
  return { valid: true };
}

export function isCatalogPriceSale(discountType: DiscountType | string): boolean {
  return discountType === "simple" || discountType === "ai_create_sale";
}

export function generateSaleCode(): string {
  const rand = Math.random().toString(36).slice(2, 10);
  return `sale_${rand}`;
}
