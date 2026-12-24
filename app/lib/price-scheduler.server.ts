import prisma from "../db.server";
import type { AdminGraphQLClient } from "./metafield-sync.server";
import { syncShopMetafieldsAndDiscountFunction } from "./metafield-sync.server";
import { syncCampaignToShopifyDiscount } from "./native-discounts.server";
import { createRetryingAdminClient } from "./scale.server";

const FETCH_VARIANTS_QUERY = `#graphql
  query FetchVariants($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on ProductVariant {
        id
        price
        compareAtPrice
        product {
          id
        }
      }
    }
  }
`;

const BULK_UPDATE_VARIANTS_MUTATION = `#graphql
  mutation ProductVariantsBulkUpdate($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
    productVariantsBulkUpdate(productId: $productId, variants: $variants) {
      productVariants {
        id
        price
        compareAtPrice
      }
      userErrors {
        field
        message
      }
    }
  }
`;

export interface SchedulerRunSummary {
  shop: string;
  activatedCampaigns: number;
  restoredCampaigns: number;
  variantsUpdated: number;
  variantsRestored: number;
  errors: string[];
}

/**
 * Fetches current live prices for a list of variant GIDs from Shopify in batches of 50.
 */
async function fetchLiveVariants(
  admin: AdminGraphQLClient,
  variantIds: string[],
): Promise<
  Map<string, { productId: string; price: string; compareAtPrice: string | null }>
> {
  const result = new Map<
    string,
    { productId: string; price: string; compareAtPrice: string | null }
  >();

  for (let i = 0; i < variantIds.length; i += 50) {
    const batch = variantIds.slice(i, i + 50);
    const res = await admin.graphql(FETCH_VARIANTS_QUERY, {
      variables: { ids: batch },
    });
    const json = (await res.json()) as {
      data?: {
        nodes?: Array<{
          id?: string;
          price?: string;
          compareAtPrice?: string | null;
          product?: { id: string };
        } | null>;
      };
    };

    for (const node of json.data?.nodes ?? []) {
      if (node && node.id && node.price && node.product?.id) {
        result.set(node.id, {
          productId: node.product.id,
          price: node.price,
          compareAtPrice: node.compareAtPrice ?? null,
        });
      }
    }
  }

  return result;
}

/**
 * Groups variant mutations by productId and calls Shopify's native `productVariantsBulkUpdate`.
 */
async function applyVariantUpdatesByProduct(
  admin: AdminGraphQLClient,
  updates: Array<{
    productId: string;
    variantId: string;
    price: string;
    compareAtPrice: string | null;
  }>,
): Promise<{ updatedCount: number; errors: string[] }> {
  const byProduct = new Map<
    string,
    Array<{ id: string; price: string; compareAtPrice: string | null }>
  >();

  for (const u of updates) {
    const list = byProduct.get(u.productId) ?? [];
    list.push({
      id: u.variantId,
      price: u.price,
      compareAtPrice: u.compareAtPrice,
    });
    byProduct.set(u.productId, list);
  }

  let updatedCount = 0;
  const errors: string[] = [];

  for (const [productId, variants] of byProduct.entries()) {
    try {
      const res = await admin.graphql(BULK_UPDATE_VARIANTS_MUTATION, {
        variables: { productId, variants },
      });
      const json = (await res.json()) as {
        data?: {
          productVariantsBulkUpdate?: {
            productVariants?: Array<{ id: string }>;
            userErrors?: Array<{ message: string }>;
          };
        };
      };
      const userErrors =
        json.data?.productVariantsBulkUpdate?.userErrors ?? [];
      if (userErrors.length > 0) {
        errors.push(...userErrors.map((e) => `${productId}: ${e.message}`));
      } else {
        updatedCount +=
          json.data?.productVariantsBulkUpdate?.productVariants?.length ??
          variants.length;
      }
    } catch (err) {
      errors.push(
        `${productId}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return { updatedCount, errors };
}

/**
 * Activates a single Simple / Auto-Create Sale by snapshotting original variant prices
 * and mutating native Shopify `price` & `compareAtPrice`.
 */
export async function activateSimpleSaleCampaign(
  shop: string,
  campaignId: string,
  admin: AdminGraphQLClient,
): Promise<{ updatedCount: number; errors: string[] }> {
  const campaign = await prisma.campaign.findFirst({
    where: { id: campaignId, shop },
    include: { items: true },
  });
  if (!campaign || campaign.items.length === 0) {
    return { updatedCount: 0, errors: [] };
  }

  const liveMap = await fetchLiveVariants(
    admin,
    campaign.items.map((i) => i.variantId),
  );

  const updates: Array<{
    productId: string;
    variantId: string;
    price: string;
    compareAtPrice: string | null;
  }> = [];

  for (const item of campaign.items) {
    const live = liveMap.get(item.variantId);
    if (!live) continue;

    // Check if an unrestored snapshot already exists for this campaign + variant
    const existingSnap = await prisma.priceSnapshot.findFirst({
      where: {
        shop,
        campaignId: campaign.id,
        variantId: item.variantId,
        restoredAt: null,
      },
    });

    const originalPrice = existingSnap ? existingSnap.originalPrice : live.price;
    const originalCompareAt = existingSnap
      ? existingSnap.originalCompareAtPrice
      : live.compareAtPrice;

    const salePriceStr = item.salePrice.toFixed(2);
    const compareAtForSale =
      parseFloat(originalPrice) > item.salePrice
        ? originalPrice
        : originalCompareAt;

    if (!existingSnap) {
      await prisma.priceSnapshot.create({
        data: {
          shop,
          campaignId: campaign.id,
          productId: live.productId,
          variantId: item.variantId,
          originalPrice,
          originalCompareAtPrice: originalCompareAt,
          appliedSalePrice: salePriceStr,
        },
      });
    } else {
      await prisma.priceSnapshot.update({
        where: { id: existingSnap.id },
        data: { appliedSalePrice: salePriceStr },
      });
    }

    updates.push({
      productId: live.productId,
      variantId: item.variantId,
      price: salePriceStr,
      compareAtPrice: compareAtForSale,
    });
  }

  const result = await applyVariantUpdatesByProduct(admin, updates);

  await prisma.campaign.update({
    where: { id: campaign.id },
    data: {
      priceApplied: true,
      status: "active",
    },
  });

  return result;
}

/**
 * Restores all unrestored PriceSnapshots for a campaign back to their exact original
 * Shopify `price` and `compareAtPrice`.
 */
export async function restoreSimpleSaleCampaign(
  shop: string,
  campaignId: string,
  admin: AdminGraphQLClient,
  nextStatus: "ended" | "scheduled" | "paused" | "active" = "ended",
): Promise<{ restoredCount: number; errors: string[] }> {
  const snapshots = await prisma.priceSnapshot.findMany({
    where: { shop, campaignId, restoredAt: null },
  });

  if (snapshots.length === 0) {
    await prisma.campaign.updateMany({
      where: { id: campaignId, shop },
      data: { priceApplied: false, status: nextStatus },
    });
    return { restoredCount: 0, errors: [] };
  }

  const updates = snapshots.map((snap) => ({
    productId: snap.productId,
    variantId: snap.variantId,
    price: snap.originalPrice,
    compareAtPrice: snap.originalCompareAtPrice,
  }));

  const { updatedCount, errors } = await applyVariantUpdatesByProduct(
    admin,
    updates,
  );

  const now = new Date();
  await prisma.priceSnapshot.updateMany({
    where: { id: { in: snapshots.map((s) => s.id) } },
    data: { restoredAt: now },
  });

  await prisma.campaign.updateMany({
    where: { id: campaignId, shop },
    data: { priceApplied: false, status: nextStatus },
  });

  return { restoredCount: updatedCount, errors };
}

/**
 * Runs a full reconciliation tick for a single shop:
 * - Restores expired or paused simple sales whose prices are still applied
 * - Activates simple sales that are now within [startsAt, endsAt]
 * - Updates status fields for dynamic campaigns
 * - Syncs Shop metafields & unified Discount Function config
 */
export async function reconcileShopSales(
  shop: string,
  rawAdmin: AdminGraphQLClient,
): Promise<SchedulerRunSummary> {
  const admin = createRetryingAdminClient(rawAdmin);
  const now = new Date();
  const summary: SchedulerRunSummary = {
    shop,
    activatedCampaigns: 0,
    restoredCampaigns: 0,
    variantsUpdated: 0,
    variantsRestored: 0,
    errors: [],
  };

  const campaigns = await prisma.campaign.findMany({
    where: { shop },
    include: { items: true },
  });

  for (const c of campaigns) {
    let parsedCfg: Record<string, unknown> = {};
    try {
      parsedCfg = JSON.parse(c.configJson || "{}");
    } catch {
      parsedCfg = {};
    }

    const isSimple =
      c.discountType === "simple" || c.discountType === "ai_create_sale";
    const isCatalogMode =
      isSimple && String(parsedCfg.deliveryMode || "native_discount") === "catalog_price";
    const shouldBeActive =
      c.status !== "paused" && now >= c.startsAt && now <= c.endsAt;
    const isEnded = now > c.endsAt;

    // Backfill any non-catalog, non-ended campaign into Shopify's native Discounts section
    if (!isCatalogMode && !isEnded && !c.shopifyDiscountId) {
      const syncDisc = await syncCampaignToShopifyDiscount(c, admin);
      summary.errors.push(...syncDisc.warnings);
    }

    if (isCatalogMode) {
      if (c.priceApplied && !shouldBeActive) {
        const nextStatus =
          c.status === "paused" ? "paused" : isEnded ? "ended" : "scheduled";
        const res = await restoreSimpleSaleCampaign(
          shop,
          c.id,
          admin,
          nextStatus,
        );
        summary.restoredCampaigns += 1;
        summary.variantsRestored += res.restoredCount;
        summary.errors.push(...res.errors);
      } else if (!c.priceApplied && shouldBeActive) {
        const res = await activateSimpleSaleCampaign(shop, c.id, admin);
        summary.activatedCampaigns += 1;
        summary.variantsUpdated += res.updatedCount;
        summary.errors.push(...res.errors);
      } else if (c.status !== "paused") {
        const expected = shouldBeActive
          ? "active"
          : isEnded
            ? "ended"
            : "scheduled";
        if (c.status !== expected) {
          await prisma.campaign.update({
            where: { id: c.id },
            data: { status: expected },
          });
        }
      }
    } else if (c.status !== "paused") {
      if (c.priceApplied) {
        const res = await restoreSimpleSaleCampaign(shop, c.id, admin, shouldBeActive ? "active" : isEnded ? "ended" : "scheduled");
        summary.restoredCampaigns += 1;
        summary.variantsRestored += res.restoredCount;
        summary.errors.push(...res.errors);
      }
      const expected = shouldBeActive
        ? "active"
        : isEnded
          ? "ended"
          : "scheduled";
      if (c.status !== expected) {
        await prisma.campaign.update({
          where: { id: c.id },
          data: { status: expected },
        });
      }
    }
  }

  // Sync dynamic rules & settings to Shop Metafields + Shopify Discount Function
  try {
    const syncRes = await syncShopMetafieldsAndDiscountFunction(shop, admin);
    if (syncRes.warnings.length > 0) {
      summary.errors.push(...syncRes.warnings);
    }
  } catch (err) {
    summary.errors.push(
      `Metafield sync failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  await prisma.shopSettings.upsert({
    where: { shop },
    create: { shop, lastCronRunAt: now },
    update: { lastCronRunAt: now },
  });

  return summary;
}
