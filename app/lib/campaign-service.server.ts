import prisma from "../db.server";
import type { AdminGraphQLClient } from "./metafield-sync.server";
import { syncShopMetafieldsAndDiscountFunction } from "./metafield-sync.server";
import {
  deleteShopifyDiscount,
  syncCampaignToShopifyDiscount,
} from "./native-discounts.server";
import {
  activateSimpleSaleCampaign,
  restoreSimpleSaleCampaign,
} from "./price-scheduler.server";
import {
  computeCampaignStatus,
  type CampaignConfig,
  type CampaignDTO,
  type DiscountType,
  type SimpleSaleItemInput,
} from "./types";
import {
  findSimpleSaleConflicts,
  generateSaleCode,
  isCatalogPriceSale,
  normalizeBulkTiers,
  validateDateRange,
  validateSimpleSaleItems,
  type ConflictDetail,
} from "./validation.server";

export interface SaveCampaignInput {
  id?: string;
  name: string;
  discountType: DiscountType;
  startsAt: string;
  endsAt: string;
  status?: "scheduled" | "active" | "ended" | "paused";
  config?: CampaignConfig;
  items?: SimpleSaleItemInput[];
  isAiGenerated?: boolean;
}

export function serializeCampaign(row: {
  id: string;
  shop: string;
  saleCode: string;
  name: string;
  discountType: string;
  status: string;
  startsAt: Date;
  endsAt: Date;
  configJson: string;
  priceApplied: boolean;
  shopifyDiscountId?: string | null;
  shopifyDiscountKind?: string | null;
  isAiGenerated: boolean;
  createdAt: Date;
  updatedAt: Date;
  items: Array<{
    productId: string;
    variantId: string;
    productTitle: string;
    variantTitle: string;
    sku: string;
    imageUrl: string;
    regularPrice: number;
    salePrice: number;
    collectionId: string | null;
  }>;
}): CampaignDTO {
  let config: CampaignConfig = {};
  try {
    config = JSON.parse(row.configJson || "{}");
  } catch {
    config = {};
  }

  return {
    id: row.id,
    shop: row.shop,
    saleCode: row.saleCode,
    name: row.name,
    discountType: row.discountType as DiscountType,
    status: computeCampaignStatus(row.startsAt, row.endsAt, row.status),
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    config,
    priceApplied: row.priceApplied,
    shopifyDiscountId: row.shopifyDiscountId ?? null,
    shopifyDiscountKind: row.shopifyDiscountKind ?? null,
    isAiGenerated: row.isAiGenerated,
    items: row.items.map((i) => ({
      productId: i.productId,
      variantId: i.variantId,
      productTitle: i.productTitle,
      variantTitle: i.variantTitle,
      sku: i.sku,
      imageUrl: i.imageUrl,
      regularPrice: i.regularPrice,
      salePrice: i.salePrice,
      collectionId: i.collectionId,
    })),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listCampaigns(shop: string): Promise<CampaignDTO[]> {
  const rows = await prisma.campaign.findMany({
    where: { shop },
    include: { items: true },
    orderBy: { startsAt: "desc" },
  });
  return rows.map(serializeCampaign);
}

export async function saveCampaign(
  shop: string,
  input: SaveCampaignInput,
  admin?: AdminGraphQLClient,
): Promise<
  | { ok: true; campaign: CampaignDTO; warnings: string[] }
  | { ok: false; error: string; conflicts?: ConflictDetail[] }
> {
  const name = (input.name || "").trim();
  if (!name) {
    return { ok: false, error: "Campaign name is required." };
  }

  const dateValidation = validateDateRange(input.startsAt, input.endsAt);
  if (!dateValidation.valid) {
    return { ok: false, error: dateValidation.error };
  }
  const { startsAt, endsAt } = dateValidation;

  const isSimple = isCatalogPriceSale(input.discountType);
  const items = input.items ?? [];

  if (isSimple) {
    const itemCheck = validateSimpleSaleItems(items);
    if (!itemCheck.valid) {
      return { ok: false, error: itemCheck.error };
    }

    // Overlap conflict check for Catalog Compare-At price mode so variants never overwrite each other
    const requestedDeliveryMode = String(
      ((input.config as Record<string, unknown>) ?? {}).deliveryMode ||
        "native_discount",
    );
    if (requestedDeliveryMode === "catalog_price") {
      const existing = await prisma.campaign.findMany({
        where: {
          shop,
          discountType: { in: ["simple", "ai_create_sale"] },
        },
        include: { items: { select: { variantId: true } } },
      });

      const conflicts = findSimpleSaleConflicts(
        { startsAt, endsAt },
        items.map((i) => i.variantId),
        existing,
        input.id,
      );

      if (conflicts.length > 0) {
        const names = conflicts
          .map((c) => `"${c.campaignName}" (${c.saleCode})`)
          .join(", ");
        return {
          ok: false,
          error: `Overlapping compare-at sale conflict detected with ${names}. Adjust dates or switch to Native Shopify Discount mode.`,
          conflicts,
        };
      }
    }
  }

  // Normalize config for specific types
  let normalizedConfig: Record<string, unknown> = {
    ...((input.config as Record<string, unknown>) ?? {}),
  };

  // Validate Discount Code method if selected
  const discountMethod = String(normalizedConfig.discountMethod || "automatic");
  if (discountMethod === "code") {
    const code = String(normalizedConfig.discountCode || "").trim();
    if (!code) {
      return {
        ok: false,
        error: "Please enter or generate a discount code.",
      };
    }
    normalizedConfig.discountCode = code;
  }

  if (input.discountType === "bulk_discount") {
    const tiers = normalizeBulkTiers(
      (normalizedConfig.tiers as Array<{ minQty: number; discount: number }>) ?? [],
    );
    if (tiers.length === 0) {
      return { ok: false, error: "Bulk discount requires at least one valid tier." };
    }
    normalizedConfig.tiers = tiers;
  }

  if (input.discountType === "total_spend") {
    const minReqType = String(normalizedConfig.minRequirementType || "subtotal");
    const threshold = Number(normalizedConfig.threshold ?? 0);
    const minQuantity = Number(normalizedConfig.minQuantity ?? 0);
    const discountAmount = Number(normalizedConfig.discountAmount ?? 0);
    if (discountAmount <= 0) {
      return {
        ok: false,
        error: "Amount Off Order requires a positive discount value.",
      };
    }
    if (minReqType === "subtotal" && threshold <= 0) {
      return {
        ok: false,
        error: "Minimum purchase amount must be greater than 0.",
      };
    }
    if (minReqType === "quantity" && minQuantity < 1) {
      return {
        ok: false,
        error: "Minimum quantity of items must be at least 1.",
      };
    }
  }

  if (input.discountType === "free_products") {
    const threshold = Number(normalizedConfig.threshold ?? 0);
    if (threshold <= 0 || !normalizedConfig.giftVariantId) {
      return {
        ok: false,
        error: "Free Gift campaign requires a spend threshold and a gift product variant.",
      };
    }
  }

  if (input.discountType === "free_shipping") {
    const minReqType = String(normalizedConfig.minRequirementType || "subtotal");
    const threshold = Number(normalizedConfig.threshold ?? 0);
    const minQuantity = Number(normalizedConfig.minQuantity ?? 0);
    const destType = String(normalizedConfig.destinationType || "all");
    const countryCodes = Array.isArray(normalizedConfig.countryCodes)
      ? normalizedConfig.countryCodes
      : [];

    if (destType === "countries" && countryCodes.length === 0) {
      return {
        ok: false,
        error: "Select at least one country code for Free Shipping.",
      };
    }
    if (minReqType === "subtotal" && threshold <= 0) {
      return {
        ok: false,
        error: "Minimum purchase amount must be greater than 0.",
      };
    }
    if (minReqType === "quantity" && minQuantity < 1) {
      return {
        ok: false,
        error: "Minimum quantity of items must be at least 1.",
      };
    }
  }

  if (input.discountType === "buy_x_for_y_discount") {
    const buyItems = Array.isArray(normalizedConfig.buyItems)
      ? normalizedConfig.buyItems
      : [];
    const getItems = Array.isArray(normalizedConfig.getItems)
      ? normalizedConfig.getItems
      : [];
    if (buyItems.length === 0 || getItems.length === 0) {
      return {
        ok: false,
        error: "BOGO campaign requires at least one Buy item and one Get item.",
      };
    }
  }

  if (input.discountType === "bundle") {
    const bundleItems = Array.isArray(normalizedConfig.items)
      ? normalizedConfig.items
      : [];
    if (bundleItems.length < 2) {
      return {
        ok: false,
        error: "Bundle discount requires at least 2 products.",
      };
    }
  }

  const now = new Date();
  const computedStatus = computeCampaignStatus(
    startsAt,
    endsAt,
    input.status,
    now,
  );
  const warnings: string[] = [];

  // Verify tenant ownership before updating an existing campaign
  if (input.id) {
    const owned = await prisma.campaign.findFirst({
      where: { id: input.id, shop },
      select: { id: true, priceApplied: true },
    });
    if (!owned) {
      return { ok: false, error: "Campaign not found for this store." };
    }
    if (isSimple && admin && owned.priceApplied) {
      const restoreRes = await restoreSimpleSaleCampaign(
        shop,
        owned.id,
        admin,
        "scheduled",
      );
      warnings.push(...restoreRes.errors);
    }
  }

  let saved;
  if (input.id) {
    saved = await prisma.$transaction(async (tx) => {
      if (isSimple) {
        await tx.simpleSaleItem.deleteMany({
          where: { campaignId: input.id, shop },
        });
      }
      return tx.campaign.update({
        where: { id: input.id },
        data: {
          name,
          discountType: input.discountType,
          status: computedStatus,
          startsAt,
          endsAt,
          configJson: JSON.stringify(normalizedConfig),
          ...(isSimple
            ? {
                items: {
                  create: items.map((item) => ({
                    shop,
                    productId: item.productId,
                    variantId: item.variantId,
                    productTitle: item.productTitle,
                    variantTitle: item.variantTitle ?? "",
                    sku: item.sku ?? "",
                    imageUrl: item.imageUrl ?? "",
                    regularPrice: Number(item.regularPrice),
                    salePrice: Number(item.salePrice),
                    collectionId: item.collectionId ?? null,
                  })),
                },
              }
            : {}),
        },
        include: { items: true },
      });
    });
  } else {
    saved = await prisma.campaign.create({
      data: {
        shop,
        saleCode: generateSaleCode(),
        name,
        discountType: input.discountType,
        status: computedStatus,
        startsAt,
        endsAt,
        configJson: JSON.stringify(normalizedConfig),
        isAiGenerated: Boolean(input.isAiGenerated),
        ...(isSimple
          ? {
              items: {
                create: items.map((item) => ({
                  shop,
                  productId: item.productId,
                  variantId: item.variantId,
                  productTitle: item.productTitle,
                  variantTitle: item.variantTitle ?? "",
                  sku: item.sku ?? "",
                  imageUrl: item.imageUrl ?? "",
                  regularPrice: Number(item.regularPrice),
                  salePrice: Number(item.salePrice),
                  collectionId: item.collectionId ?? null,
                })),
              },
            }
          : {}),
      },
      include: { items: true },
    });
  }

  // Sync directly to Shopify's native Discounts section (Basic / BXGY / Free Shipping / App Function)
  // or apply catalog compare-at prices if explicitly selected.
  if (admin) {
    const deliveryMode = String(
      normalizedConfig.deliveryMode || "native_discount",
    );
    const discountSync = await syncCampaignToShopifyDiscount(saved, admin);
    warnings.push(...discountSync.warnings);

    if (isSimple && deliveryMode === "catalog_price" && computedStatus === "active") {
      const actRes = await activateSimpleSaleCampaign(shop, saved.id, admin);
      warnings.push(...actRes.errors);
    }

    // Always keep Shop Metafields updated for Theme App Extensions
    const syncRes = await syncShopMetafieldsAndDiscountFunction(shop, admin);
    warnings.push(...syncRes.warnings);

    const refreshed = await prisma.campaign.findUnique({
      where: { id: saved.id },
      include: { items: true },
    });
    if (refreshed) saved = refreshed;
  }

  return { ok: true, campaign: serializeCampaign(saved), warnings };
}

/**
 * Updates campaign start/end dates (used by FullCalendar drag & resize).
 */
export async function updateCampaignDates(
  shop: string,
  campaignId: string,
  startsAtRaw: string,
  endsAtRaw: string,
  admin?: AdminGraphQLClient,
): Promise<
  | { ok: true; campaign: CampaignDTO; warnings: string[] }
  | { ok: false; error: string; conflicts?: ConflictDetail[] }
> {
  const existing = await prisma.campaign.findFirst({
    where: { id: campaignId, shop },
    include: { items: true },
  });
  if (!existing) {
    return { ok: false, error: "Campaign not found." };
  }

  return saveCampaign(
    shop,
    {
      id: existing.id,
      name: existing.name,
      discountType: existing.discountType as DiscountType,
      startsAt: startsAtRaw,
      endsAt: endsAtRaw,
      status: existing.status === "paused" ? "paused" : undefined,
      config: JSON.parse(existing.configJson || "{}"),
      items: existing.items.map((i) => ({
        productId: i.productId,
        variantId: i.variantId,
        productTitle: i.productTitle,
        variantTitle: i.variantTitle,
        sku: i.sku,
        imageUrl: i.imageUrl,
        regularPrice: i.regularPrice,
        salePrice: i.salePrice,
        collectionId: i.collectionId,
      })),
    },
    admin,
  );
}

/**
 * Duplicates a campaign (optionally onto a new start date — used by calendar right-click Paste/Duplicate).
 */
export async function duplicateCampaign(
  shop: string,
  campaignId: string,
  targetStartIso?: string,
  admin?: AdminGraphQLClient,
) {
  const source = await prisma.campaign.findFirst({
    where: { id: campaignId, shop },
    include: { items: true },
  });
  if (!source) {
    return { ok: false as const, error: "Source campaign not found." };
  }

  const durationMs = source.endsAt.getTime() - source.startsAt.getTime();
  let newStart: Date;
  if (targetStartIso) {
    newStart = new Date(targetStartIso);
  } else {
    // Shift right after source ends to avoid immediate simple-sale overlap
    newStart = new Date(source.endsAt.getTime() + 60_000);
  }
  const newEnd = new Date(newStart.getTime() + Math.max(3600_000, durationMs));

  return saveCampaign(
    shop,
    {
      name: `${source.name} (Copy)`,
      discountType: source.discountType as DiscountType,
      startsAt: newStart.toISOString(),
      endsAt: newEnd.toISOString(),
      config: JSON.parse(source.configJson || "{}"),
      items: source.items.map((i) => ({
        productId: i.productId,
        variantId: i.variantId,
        productTitle: i.productTitle,
        variantTitle: i.variantTitle,
        sku: i.sku,
        imageUrl: i.imageUrl,
        regularPrice: i.regularPrice,
        salePrice: i.salePrice,
        collectionId: i.collectionId,
      })),
    },
    admin,
  );
}

/**
 * Deletes a campaign, restoring any applied catalog sale prices and re-syncing metafields.
 */
export async function deleteCampaign(
  shop: string,
  campaignId: string,
  admin?: AdminGraphQLClient,
): Promise<{ ok: true; warnings: string[] } | { ok: false; error: string }> {
  const existing = await prisma.campaign.findFirst({
    where: { id: campaignId, shop },
  });
  if (!existing) {
    return { ok: false, error: "Campaign not found." };
  }

  const warnings: string[] = [];
  if (existing.shopifyDiscountId && admin) {
    const delErrs = await deleteShopifyDiscount(admin, existing.shopifyDiscountId);
    warnings.push(...delErrs);
  }
  if (existing.priceApplied && admin) {
    const res = await restoreSimpleSaleCampaign(shop, existing.id, admin, "ended");
    warnings.push(...res.errors);
  }

  await prisma.campaign.delete({ where: { id: existing.id } });

  if (admin) {
    const syncRes = await syncShopMetafieldsAndDiscountFunction(shop, admin);
    warnings.push(...syncRes.warnings);
  }

  return { ok: true, warnings };
}
