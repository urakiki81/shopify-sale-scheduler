import type { CampaignDTO, DiscountType } from "./types";

export interface CampaignConflict {
  otherId: string;
  otherName: string;
  otherDiscountType: DiscountType;
  otherStartsAt: string;
  otherEndsAt: string;
  severity: "high" | "medium";
  reason: string;
  sharedProductCount: number;
  canStack: boolean;
}

export interface CandidateCampaignForConflict {
  id?: string;
  discountType: DiscountType;
  startsAt: string | Date;
  endsAt: string | Date;
  productIds?: string[];
  collectionIds?: string[];
  deliveryMode?: "native_discount" | "catalog_price";
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
  combinesWithShippingDiscounts?: boolean;
}

function getDiscountClass(
  type: DiscountType,
): "product" | "order" | "shipping" {
  if (type === "total_spend" || type === "free_products") return "order";
  if (type === "free_shipping") return "shipping";
  return "product";
}

function extractTargetsFromCampaign(c: CampaignDTO): {
  isStorewide: boolean;
  productIds: Set<string>;
  collectionIds: Set<string>;
  deliveryMode: "native_discount" | "catalog_price";
  combinesProduct: boolean;
  combinesOrder: boolean;
  combinesShipping: boolean;
} {
  const cfg = (c.config ?? {}) as Record<string, unknown>;
  const productIds = new Set<string>();
  const collectionIds = new Set<string>();

  for (const item of c.items ?? []) {
    if (item.productId) productIds.add(item.productId);
    if (item.collectionId) collectionIds.add(item.collectionId);
  }

  const scanTargets = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (!entry || typeof entry !== "object") continue;
      const obj = entry as { type?: string; id?: string; productId?: string };
      if (obj.productId) productIds.add(obj.productId);
      else if (obj.type === "collection" && obj.id) collectionIds.add(obj.id);
      else if (obj.type === "product" && obj.id) productIds.add(obj.id);
    }
  };

  scanTargets(cfg.buyItems);
  scanTargets(cfg.getItems);
  scanTargets(cfg.targets);
  scanTargets(cfg.items);

  const isStorewide =
    c.discountType === "total_spend" ||
    c.discountType === "free_shipping" ||
    c.discountType === "free_products" ||
    (c.discountType === "bulk_discount" &&
      productIds.size === 0 &&
      collectionIds.size === 0);

  return {
    isStorewide,
    productIds,
    collectionIds,
    deliveryMode:
      cfg.deliveryMode === "catalog_price"
        ? "catalog_price"
        : "native_discount",
    combinesProduct: cfg.combinesWithProductDiscounts !== false,
    combinesOrder: cfg.combinesWithOrderDiscounts !== false,
    combinesShipping: cfg.combinesWithShippingDiscounts !== false,
  };
}

function canTwoDiscountsStack(
  classA: "product" | "order" | "shipping",
  aCombines: { product: boolean; order: boolean; shipping: boolean },
  classB: "product" | "order" | "shipping",
  bCombines: { product: boolean; order: boolean; shipping: boolean },
): boolean {
  const aAllowsB =
    classB === "product"
      ? aCombines.product
      : classB === "order"
        ? aCombines.order
        : aCombines.shipping;
  const bAllowsA =
    classA === "product"
      ? bCombines.product
      : classA === "order"
        ? bCombines.order
        : bCombines.shipping;
  return aAllowsB && bAllowsA;
}

function formatShortRange(startsAt: string, endsAt: string): string {
  const fmt = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  };
  return `${fmt(startsAt)} – ${fmt(endsAt)}`;
}

/**
 * Detects overlapping date windows and double-discount stacking conflicts
 * between a candidate campaign and all other non-paused campaigns.
 */
export function findCampaignConflicts(
  candidate: CandidateCampaignForConflict,
  allCampaigns: CampaignDTO[],
): CampaignConflict[] {
  const startA = new Date(candidate.startsAt).getTime();
  const endA = new Date(candidate.endsAt).getTime();
  if (!Number.isFinite(startA) || !Number.isFinite(endA) || endA <= startA) {
    return [];
  }

  const candProducts = new Set(candidate.productIds ?? []);
  const candCollections = new Set(candidate.collectionIds ?? []);
  const candStorewide =
    candidate.discountType === "total_spend" ||
    candidate.discountType === "free_shipping" ||
    candidate.discountType === "free_products" ||
    (candidate.discountType === "bulk_discount" &&
      candProducts.size === 0 &&
      candCollections.size === 0);

  const classA = getDiscountClass(candidate.discountType);
  const aCombines = {
    product: candidate.combinesWithProductDiscounts !== false,
    order: candidate.combinesWithOrderDiscounts !== false,
    shipping: candidate.combinesWithShippingDiscounts !== false,
  };
  const candCatalog = candidate.deliveryMode === "catalog_price";

  const conflicts: CampaignConflict[] = [];

  for (const other of allCampaigns) {
    if (candidate.id && other.id === candidate.id) continue;
    if (other.status === "paused") continue;

    const startB = new Date(other.startsAt).getTime();
    const endB = new Date(other.endsAt).getTime();
    if (!Number.isFinite(startB) || !Number.isFinite(endB)) continue;

    // Must overlap in time
    if (!(startA < endB && endA > startB)) continue;

    const otherInfo = extractTargetsFromCampaign(other);
    const classB = getDiscountClass(other.discountType);
    const bCombines = {
      product: otherInfo.combinesProduct,
      order: otherInfo.combinesOrder,
      shipping: otherInfo.combinesShipping,
    };

    let sharedProductCount = 0;
    for (const pid of candProducts) {
      if (otherInfo.productIds.has(pid)) sharedProductCount++;
    }
    let sharedCollectionCount = 0;
    for (const cid of candCollections) {
      if (otherInfo.collectionIds.has(cid)) sharedCollectionCount++;
    }

    const bothCatalogOverlap =
      candCatalog &&
      otherInfo.deliveryMode === "catalog_price" &&
      sharedProductCount > 0;

    // Catalog compare-at sale prices ALWAYS stack on top of checkout discounts
    const catalogPlusCheckout =
      (candCatalog || otherInfo.deliveryMode === "catalog_price") &&
      (sharedProductCount > 0 || candStorewide || otherInfo.isStorewide);

    const canStack =
      catalogPlusCheckout ||
      canTwoDiscountsStack(classA, aCombines, classB, bCombines);

    const range = formatShortRange(other.startsAt, other.endsAt);

    if (bothCatalogOverlap) {
      conflicts.push({
        otherId: other.id,
        otherName: other.name,
        otherDiscountType: other.discountType,
        otherStartsAt: other.startsAt,
        otherEndsAt: other.endsAt,
        severity: "high",
        sharedProductCount,
        canStack: true,
        reason: `Catalog price conflict: "${other.name}" (${range}) also edits live prices on ${sharedProductCount} shared product(s).`,
      });
    } else if (sharedProductCount > 0 || sharedCollectionCount > 0) {
      const targetDesc =
        sharedProductCount > 0
          ? `${sharedProductCount} shared product(s)`
          : `${sharedCollectionCount} shared collection(s)`;
      conflicts.push({
        otherId: other.id,
        otherName: other.name,
        otherDiscountType: other.discountType,
        otherStartsAt: other.startsAt,
        otherEndsAt: other.endsAt,
        severity: canStack ? "high" : "medium",
        sharedProductCount,
        canStack,
        reason: canStack
          ? `Double-discount risk: Overlaps with "${other.name}" (${range}) on ${targetDesc} and both discounts can combine.`
          : `Overlaps with "${other.name}" (${range}) on ${targetDesc} (combinations disabled — Shopify will only apply the best discount).`,
      });
    } else if (candStorewide || otherInfo.isStorewide) {
      conflicts.push({
        otherId: other.id,
        otherName: other.name,
        otherDiscountType: other.discountType,
        otherStartsAt: other.startsAt,
        otherEndsAt: other.endsAt,
        severity: canStack ? "high" : "medium",
        sharedProductCount: 0,
        canStack,
        reason: canStack
          ? `Double-discount risk: Runs at the same time as "${other.name}" (${range}) and both discounts can stack at checkout.`
          : `Runs during the same window as "${other.name}" (${range}).`,
      });
    }
  }

  return conflicts.sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1,
  );
}

/**
 * Computes all active/upcoming campaign conflicts across the calendar.
 */
export function buildConflictMap(
  campaigns: CampaignDTO[],
): Record<string, CampaignConflict[]> {
  const map: Record<string, CampaignConflict[]> = {};
  for (const c of campaigns) {
    if (c.status === "paused" || c.status === "ended") continue;
    const info = extractTargetsFromCampaign(c);
    const list = findCampaignConflicts(
      {
        id: c.id,
        discountType: c.discountType,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        productIds: Array.from(info.productIds),
        collectionIds: Array.from(info.collectionIds),
        deliveryMode: info.deliveryMode,
        combinesWithProductDiscounts: info.combinesProduct,
        combinesWithOrderDiscounts: info.combinesOrder,
        combinesWithShippingDiscounts: info.combinesShipping,
      },
      campaigns.filter((other) => other.status !== "ended"),
    );
    if (list.length > 0) {
      map[c.id] = list;
    }
  }
  return map;
}
