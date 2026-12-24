import prisma from "../db.server";
import { getMonthlyAnalytics } from "./analytics.server";
import {
  computeCampaignStatus,
  DEFAULT_DISPLAY_SETTINGS,
  type CampaignConfig,
  type DisplaySettings,
} from "./types";

export interface AdminGraphQLClient {
  graphql: (
    query: string,
    options?: { variables?: Record<string, unknown> },
  ) => Promise<Response>;
}

export interface SyncedRulePayload {
  id: string;
  saleCode: string;
  name: string;
  discountType: string;
  startsAt: string;
  endsAt: string;
  config: CampaignConfig;
  resolvedCollectionProductIds?: Record<string, string[]>;
}

export interface SyncedPromoBannerItem {
  id: string;
  name: string;
  discountType: string;
  startsAt: string;
  endsAt: string;
  offerSummary: string;
  badgeLabel: string;
  deliveryMode: "native_discount" | "catalog_price";
  discountMethod: "automatic" | "code";
  discountCode: string | null;
  discountMode?: "percentage" | "fixed_off" | "set_price" | "custom";
  discountValue?: number;
  productIds: string[]; // ["*"] for storewide campaigns
  productHandles?: Record<string, string>; // handle -> productId
  itemPrices?: Record<string, { regularPrice: number; salePrice: number }>; // productId -> price preview
}

export interface StorefrontRulesMetafield {
  version: number;
  syncedAt: string;
  currencyCode: string;
  ianaTimezone: string;
  rules: SyncedRulePayload[];
  activePromos?: SyncedPromoBannerItem[];
}

const SHOP_INFO_QUERY = `#graphql
  query ShopInfo {
    shop {
      id
      ianaTimezone
      currencyCode
    }
    currentAppInstallation {
      id
    }
    shopifyFunctions(first: 25) {
      nodes {
        id
        title
        apiType
        app {
          handle
        }
      }
    }
  }
`;

const COLLECTION_PRODUCTS_QUERY = `#graphql
  query CollectionProducts($id: ID!) {
    collection(id: $id) {
      id
      products(first: 250) {
        nodes {
          id
          handle
        }
      }
    }
  }
`;

const RESOLVE_PRODUCT_HANDLES_QUERY = `#graphql
  query ResolveProductHandles($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        handle
      }
    }
  }
`;

const CREATE_AUTOMATIC_APP_DISCOUNT = `#graphql
  mutation CreateAutomaticAppDiscount($discount: DiscountAutomaticAppInput!) {
    discountAutomaticAppCreate(automaticAppDiscount: $discount) {
      automaticAppDiscount {
        discountId
        title
        status
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const UPDATE_AUTOMATIC_APP_DISCOUNT = `#graphql
  mutation UpdateAutomaticAppDiscount($id: ID!, $discount: DiscountAutomaticAppInput!) {
    discountAutomaticAppUpdate(id: $id, automaticAppDiscount: $discount) {
      automaticAppDiscount {
        discountId
        status
      }
      userErrors {
        field
        message
      }
    }
  }
`;

const DELETE_LEGACY_DISCOUNT_MUTATION = `#graphql
  mutation DeleteLegacyAutomaticDiscount($id: ID!) {
    discountAutomaticDelete(id: $id) {
      deletedAutomaticDiscountId
      userErrors { message }
    }
  }
`;

const CREATE_METAFIELD_DEFINITION = `#graphql
  mutation CreateAppMetafieldDefinition($definition: MetafieldDefinitionInput!) {
    metafieldDefinitionCreate(definition: $definition) {
      createdDefinition {
        id
        namespace
        key
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const SET_METAFIELDS_MUTATION = `#graphql
  mutation SetAppMetafields($metafields: [MetafieldsSetInput!]!) {
    metafieldsSet(metafields: $metafields) {
      metafields {
        id
        namespace
        key
      }
      userErrors {
        field
        message
        code
      }
    }
  }
`;

const DYNAMIC_DISCOUNT_TYPES = new Set([
  "buy_x_for_y_discount",
  "bulk_discount",
  "total_spend",
  "free_products",
  "free_shipping",
  "bundle",
]);

/**
 * Collects all Shopify Collection GIDs referenced in a campaign config so we can
 * pre-resolve their product IDs for both the Discount Function and Theme Extension.
 */
export function extractCollectionIdsFromConfig(config: Record<string, unknown>): string[] {
  const ids = new Set<string>();

  const scanTargetArray = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (
        item &&
        typeof item === "object" &&
        (item as { type?: string }).type === "collection" &&
        typeof (item as { id?: string }).id === "string"
      ) {
        ids.add((item as { id: string }).id);
      }
    }
  };

  scanTargetArray(config.buyItems);
  scanTargetArray(config.getItems);
  scanTargetArray(config.targets);

  if (Array.isArray(config.excludedCollectionIds)) {
    for (const cid of config.excludedCollectionIds) {
      if (typeof cid === "string" && cid.trim()) ids.add(cid.trim());
    }
  }

  return Array.from(ids);
}

function buildShortOfferSummary(
  discountType: string,
  cfg: Record<string, unknown>,
  currencyCode: string,
): string {
  const money = (v: unknown) => `${currencyCode} ${Number(v || 0).toFixed(0)}`;
  switch (discountType) {
    case "simple":
    case "ai_create_sale": {
      const mode = String(cfg.discountMode || "percentage");
      const val = Number(cfg.discountValue ?? 0);
      if (mode === "percentage" && val > 0) return `${val}% Off Selected Products`;
      if (mode === "fixed_off" && val > 0) return `${money(val)} Off Selected Products`;
      return "Special Sale Prices";
    }
    case "total_spend": {
      const amt = Number(cfg.discountAmount ?? 10);
      const label = cfg.amountType === "fixed" ? `${money(amt)} Off` : `${amt}% Off`;
      if (cfg.minRequirementType === "subtotal" && Number(cfg.threshold || 0) > 0) {
        return `${label} Orders Over ${money(cfg.threshold)}`;
      }
      if (cfg.minRequirementType === "quantity" && Number(cfg.minQuantity || 0) > 0) {
        return `${label} on ${cfg.minQuantity}+ Items`;
      }
      return `${label} Your Order`;
    }
    case "buy_x_for_y_discount": {
      const buyQty = Number(cfg.buyQuantity ?? 1);
      const getQty = Number(cfg.getQuantity ?? 1);
      const effect = String(cfg.discountEffectType || "free");
      const pct = Number(cfg.discountPercentage ?? 100);
      if (effect === "free" || pct >= 100) return `Buy ${buyQty}, Get ${getQty} Free`;
      if (effect === "amount" && Number(cfg.discountAmountOff || 0) > 0) {
        return `Buy ${buyQty}, Get ${getQty} (${money(cfg.discountAmountOff)} Off)`;
      }
      return `Buy ${buyQty}, Get ${getQty} at ${pct}% Off`;
    }
    case "free_shipping": {
      if (cfg.minRequirementType === "subtotal" && Number(cfg.threshold || 0) > 0) {
        return `Free Shipping Over ${money(cfg.threshold)}`;
      }
      return "Free Shipping";
    }
    case "bulk_discount": {
      const tiers = Array.isArray(cfg.tiers)
        ? (cfg.tiers as Array<{ minQty: number; discount: number }>)
        : [];
      const top = tiers.reduce((m, t) => Math.max(m, Number(t.discount || 0)), 0);
      return top > 0 ? `Save Up to ${top}% with Bulk Pricing` : "Volume Discounts Available";
    }
    case "free_products":
      return cfg.giftTitle
        ? `Free ${String(cfg.giftTitle)} Over ${money(cfg.threshold)}`
        : "Free Gift with Purchase";
    case "bundle":
      return "Bundle & Save";
    default:
      return "Limited-Time Sale";
  }
}

function buildShortBadgeLabel(
  discountType: string,
  cfg: Record<string, unknown>,
  currencyCode: string,
): string {
  const moneyShort = (v: unknown) => {
    const n = Number(v || 0);
    const formatted = Number.isInteger(n) ? String(n) : n.toFixed(2);
    return currencyCode === "USD" ? `$${formatted}` : `${currencyCode} ${formatted}`;
  };
  switch (discountType) {
    case "simple":
    case "ai_create_sale": {
      const mode = String(cfg.discountMode || "percentage");
      const val = Number(cfg.discountValue ?? 0);
      if (mode === "percentage" && val > 0) return `Sale · ${val}% Off`;
      if (mode === "fixed_off" && val > 0) return `Sale · ${moneyShort(val)} Off`;
      return "On Sale";
    }
    case "buy_x_for_y_discount": {
      const buyQty = Number(cfg.buyQuantity ?? 1);
      const getQty = Number(cfg.getQuantity ?? 1);
      const effect = String(cfg.discountEffectType || "free");
      const pct = Number(cfg.discountPercentage ?? 100);
      if (effect === "free" || pct >= 100) return `Buy ${buyQty} Get ${getQty} Free`;
      return `Buy ${buyQty} Get ${getQty} (${pct}% Off)`;
    }
    case "bulk_discount": {
      const tiers = Array.isArray(cfg.tiers)
        ? (cfg.tiers as Array<{ minQty: number; discount: number }>)
        : [];
      const top = tiers.reduce((m, t) => Math.max(m, Number(t.discount || 0)), 0);
      return top > 0 ? `Bulk Save Up to ${top}%` : "Bulk Discount";
    }
    case "bundle":
      return "Bundle Deal";
    default:
      return "Sale";
  }
}

/**
 * Builds the deterministic rules payload stored in Shop & Discount metafields.
 */
export function buildStorefrontRulesPayload(params: {
  currencyCode: string;
  ianaTimezone: string;
  campaigns: Array<{
    id: string;
    saleCode: string;
    name: string;
    discountType: string;
    status: string;
    startsAt: Date;
    endsAt: Date;
    configJson: string;
    items?: Array<{
      productId: string;
      regularPrice?: number;
      salePrice?: number;
    }>;
  }>;
  collectionProductMap: Record<string, string[]>;
  productHandleMap?: Record<string, string>;
  now?: Date;
}): StorefrontRulesMetafield {
  const now = params.now ?? new Date();
  const rules: SyncedRulePayload[] = [];
  const activePromos: SyncedPromoBannerItem[] = [];
  const handleMap = params.productHandleMap ?? {};

  for (const c of params.campaigns) {
    if (c.status === "paused") continue;
    // Include currently active and upcoming rules (ended rules are excluded)
    if (c.endsAt <= now) continue;

    let parsedConfig: Record<string, unknown> = {};
    try {
      parsedConfig = JSON.parse(c.configJson || "{}");
    } catch {
      parsedConfig = {};
    }

    const colIds = extractCollectionIdsFromConfig(parsedConfig);
    const resolvedCollectionProductIds: Record<string, string[]> = {};
    for (const cid of colIds) {
      if (params.collectionProductMap[cid]) {
        resolvedCollectionProductIds[cid] = params.collectionProductMap[cid];
      }
    }

    // Collect product IDs targeted by this campaign for Storefront Badges, Prices, Banners & Countdowns
    const prodIds = new Set<string>();
    const itemPrices: Record<string, { regularPrice: number; salePrice: number }> =
      {};
    if (
      c.discountType === "total_spend" ||
      c.discountType === "free_shipping" ||
      c.discountType === "free_products"
    ) {
      prodIds.add("*");
    } else {
      for (const item of c.items ?? []) {
        if (item.productId) {
          prodIds.add(item.productId);
          if (
            typeof item.regularPrice === "number" &&
            typeof item.salePrice === "number" &&
            item.regularPrice > 0 &&
            item.salePrice >= 0 &&
            item.salePrice < item.regularPrice &&
            !itemPrices[item.productId]
          ) {
            itemPrices[item.productId] = {
              regularPrice: item.regularPrice,
              salePrice: item.salePrice,
            };
          }
        }
      }
      const addTargets = (arr: unknown) => {
        if (!Array.isArray(arr)) return;
        for (const t of arr) {
          if (!t || typeof t !== "object") continue;
          const obj = t as { type?: string; id?: string; productId?: string };
          if (obj.productId) prodIds.add(obj.productId);
          else if (obj.type === "product" && obj.id) prodIds.add(obj.id);
          else if (obj.type === "collection" && obj.id) {
            for (const pid of resolvedCollectionProductIds[obj.id] ?? []) {
              prodIds.add(pid);
            }
          }
        }
      };
      addTargets(parsedConfig.buyItems);
      addTargets(parsedConfig.getItems);
      addTargets(parsedConfig.targets);
      addTargets(parsedConfig.items);
      if (prodIds.size === 0 && c.discountType === "bulk_discount") {
        prodIds.add("*");
      }
    }

    const productIdList = Array.from(prodIds).slice(0, 150);
    const productHandles: Record<string, string> = {};
    for (const pid of productIdList) {
      if (handleMap[pid]) {
        productHandles[handleMap[pid]] = pid;
      }
    }

    const rawMode = String(parsedConfig.discountMode || "");
    const discountMode =
      rawMode === "percentage" ||
      rawMode === "fixed_off" ||
      rawMode === "set_price"
        ? rawMode
        : "custom";

    activePromos.push({
      id: c.id,
      name: c.name,
      discountType: c.discountType,
      startsAt: c.startsAt.toISOString(),
      endsAt: c.endsAt.toISOString(),
      offerSummary: buildShortOfferSummary(
        c.discountType,
        parsedConfig,
        params.currencyCode,
      ),
      badgeLabel: buildShortBadgeLabel(
        c.discountType,
        parsedConfig,
        params.currencyCode,
      ),
      deliveryMode:
        parsedConfig.deliveryMode === "catalog_price"
          ? "catalog_price"
          : "native_discount",
      discountMethod:
        parsedConfig.discountMethod === "code" ? "code" : "automatic",
      discountCode:
        parsedConfig.discountMethod === "code" && parsedConfig.discountCode
          ? String(parsedConfig.discountCode)
          : null,
      discountMode,
      discountValue: Number(parsedConfig.discountValue ?? 0) || undefined,
      productIds: productIdList,
      ...(Object.keys(productHandles).length > 0 ? { productHandles } : {}),
      ...(Object.keys(itemPrices).length > 0 ? { itemPrices } : {}),
    });

    if (!DYNAMIC_DISCOUNT_TYPES.has(c.discountType)) continue;

    rules.push({
      id: c.id,
      saleCode: c.saleCode,
      name: c.name,
      discountType: c.discountType,
      startsAt: c.startsAt.toISOString(),
      endsAt: c.endsAt.toISOString(),
      config: parsedConfig,
      ...(Object.keys(resolvedCollectionProductIds).length > 0
        ? { resolvedCollectionProductIds }
        : {}),
    });
  }

  return {
    version: 1,
    syncedAt: now.toISOString(),
    currencyCode: params.currencyCode,
    ianaTimezone: params.ianaTimezone,
    rules,
    activePromos,
  };
}

/**
 * Ensures ShopSettings exists and syncs shop timezone, currency, display settings,
 * storefront metafields, and the unified Shopify Discount Function node.
 */
export async function syncShopMetafieldsAndDiscountFunction(
  shop: string,
  admin: AdminGraphQLClient,
): Promise<{
  synced: boolean;
  discountId: string | null;
  rulesCount: number;
  warnings: string[];
}> {
  const warnings: string[] = [];

  // 1. Fetch shop info & registered Shopify Functions
  const infoRes = await admin.graphql(SHOP_INFO_QUERY);
  const infoJson = (await infoRes.json()) as {
    data?: {
      shop?: { id: string; ianaTimezone: string; currencyCode: string };
      currentAppInstallation?: { id: string };
      shopifyFunctions?: {
        nodes: Array<{ id: string; title: string; apiType: string }>;
      };
    };
  };

  const shopId = infoJson.data?.shop?.id;
  const appInstallationId = infoJson.data?.currentAppInstallation?.id;
  const ianaTimezone = infoJson.data?.shop?.ianaTimezone || "UTC";
  const currencyCode = infoJson.data?.shop?.currencyCode || "USD";

  if (!shopId) {
    return {
      synced: false,
      discountId: null,
      rulesCount: 0,
      warnings: ["Could not resolve Shopify Shop GID."],
    };
  }

  const settings = await prisma.shopSettings.upsert({
    where: { shop },
    create: {
      shop,
      ianaTimezone,
      currencyCode,
      displaySettingsJson: JSON.stringify(DEFAULT_DISPLAY_SETTINGS),
    },
    update: {
      ianaTimezone,
      currencyCode,
    },
  });

  // 2. Load active & upcoming campaigns (including items for storefront badges, prices & countdowns)
  const now = new Date();
  const campaigns = await prisma.campaign.findMany({
    where: {
      shop,
      status: { not: "paused" },
      endsAt: { gt: now },
    },
    include: {
      items: {
        select: { productId: true, regularPrice: true, salePrice: true },
      },
    },
    orderBy: { startsAt: "asc" },
  });

  // 3. Resolve collection product IDs & product handles referenced by campaigns
  const allCollectionIds = new Set<string>();
  const allProductIds = new Set<string>();
  for (const c of campaigns) {
    for (const item of c.items) {
      if (item.productId) allProductIds.add(item.productId);
    }
    try {
      const parsed = JSON.parse(c.configJson || "{}");
      for (const cid of extractCollectionIdsFromConfig(parsed)) {
        allCollectionIds.add(cid);
      }
      for (const key of ["buyItems", "getItems", "targets", "items"]) {
        const arr = parsed[key];
        if (!Array.isArray(arr)) continue;
        for (const t of arr) {
          if (!t || typeof t !== "object") continue;
          const obj = t as { type?: string; id?: string; productId?: string };
          if (obj.productId) allProductIds.add(obj.productId);
          else if (obj.type === "product" && obj.id) allProductIds.add(obj.id);
        }
      }
    } catch {
      // ignore invalid JSON
    }
  }

  const collectionProductMap: Record<string, string[]> = {};
  const productHandleMap: Record<string, string> = {};

  for (const cid of allCollectionIds) {
    try {
      const colRes = await admin.graphql(COLLECTION_PRODUCTS_QUERY, {
        variables: { id: cid },
      });
      const colJson = (await colRes.json()) as {
        data?: {
          collection?: {
            products?: { nodes: Array<{ id: string; handle?: string }> };
          };
        };
      };
      const nodes = colJson.data?.collection?.products?.nodes ?? [];
      collectionProductMap[cid] = nodes.map((n) => n.id);
      for (const n of nodes) {
        if (n.id && n.handle) productHandleMap[n.id] = n.handle;
      }
    } catch {
      warnings.push(`Could not resolve products for collection ${cid}`);
    }
  }

  const missingHandleIds = Array.from(allProductIds)
    .filter((pid) => !productHandleMap[pid])
    .slice(0, 100);

  if (missingHandleIds.length > 0) {
    try {
      const handleRes = await admin.graphql(RESOLVE_PRODUCT_HANDLES_QUERY, {
        variables: { ids: missingHandleIds },
      });
      const handleJson = (await handleRes.json()) as {
        data?: {
          nodes?: Array<{ id?: string; handle?: string } | null>;
        };
      };
      for (const node of handleJson.data?.nodes ?? []) {
        if (node?.id && node?.handle) {
          productHandleMap[node.id] = node.handle;
        }
      }
    } catch {
      // non-fatal
    }
  }

  const payload = buildStorefrontRulesPayload({
    currencyCode,
    ianaTimezone,
    campaigns,
    collectionProductMap,
    productHandleMap,
    now,
  });

  // 4. Parse display settings with defaults
  let displaySettings: DisplaySettings = { ...DEFAULT_DISPLAY_SETTINGS };
  try {
    displaySettings = {
      ...DEFAULT_DISPLAY_SETTINGS,
      ...(JSON.parse(settings.displaySettingsJson || "{}") as Partial<DisplaySettings>),
    };
  } catch {
    // fallback to defaults
  }

  // 4b. Ensure $app:sale_scheduler Shop metafield definitions have PUBLIC_READ storefront access
  // so OS 2.0 Theme App Extensions can read them natively in Liquid.
  for (const def of [
    {
      name: "Sale Scheduler Active Rules",
      key: "active_rules",
      description: "Active and upcoming campaign rules for Theme App Extensions",
    },
    {
      name: "Sale Scheduler Display Settings",
      key: "display_settings",
      description: "Storefront styling and messaging for Sale Scheduler widgets",
    },
  ]) {
    try {
      await admin.graphql(CREATE_METAFIELD_DEFINITION, {
        variables: {
          definition: {
            name: def.name,
            namespace: "$app:sale_scheduler",
            key: def.key,
            description: def.description,
            type: "json",
            ownerType: "SHOP",
            access: {
              admin: "MERCHANT_READ",
              storefront: "PUBLIC_READ",
            },
          },
        },
      });
    } catch {
      // Definition already exists or permission handled on next sync
    }
  }

function buildSidekickCampaignDetails(
  c: {
    discountType: string;
    items: Array<{
      productTitle: string;
      regularPrice: number;
      salePrice: number;
    }>;
  },
  cfg: Record<string, unknown>,
  currencyCode: string,
): {
  discountTypeLabel: string;
  summary: string;
  details: Record<string, unknown>;
} {
  const money = (v: unknown) => `${currencyCode} ${Number(v || 0).toFixed(2)}`;
  const itemTitles = Array.from(
    new Set(c.items.map((i) => i.productTitle).filter(Boolean)),
  ).slice(0, 6);

  const extractTitles = (arr: unknown): string[] => {
    if (!Array.isArray(arr)) return [];
    return arr
      .map((entry) =>
        entry && typeof entry === "object"
          ? String((entry as { title?: unknown }).title || "")
          : "",
      )
      .filter(Boolean)
      .slice(0, 6);
  };

  switch (c.discountType) {
    case "simple":
    case "ai_create_sale": {
      const mode = String(cfg.discountMode || "percentage");
      const val = Number(cfg.discountValue ?? 0);
      const delivery =
        cfg.deliveryMode === "catalog_price"
          ? "Catalog Compare-At Prices"
          : "Shopify Native Discount";
      const valText =
        mode === "percentage" && val > 0
          ? `${val}% off`
          : mode === "fixed_off" && val > 0
            ? `${money(val)} off`
            : mode === "set_price" && val > 0
              ? `Set price ${money(val)}`
              : "Custom per-item sale prices";
      const targetText =
        itemTitles.length > 0
          ? `${c.items.length} variant(s): ${itemTitles.join(", ")}`
          : `${c.items.length} variant(s)`;
      return {
        discountTypeLabel: "Amount Off Products",
        summary: `${valText} on ${targetText} (${delivery})`,
        details: {
          discountMode: mode,
          discountValue: val,
          deliveryMode: cfg.deliveryMode || "native_discount",
          targetProducts: itemTitles,
        },
      };
    }

    case "total_spend": {
      const amt = Number(cfg.discountAmount ?? 10);
      const amtType = cfg.amountType === "fixed" ? "fixed" : "percentage";
      const minType = String(cfg.minRequirementType || "subtotal");
      const threshold = Number(cfg.threshold ?? 0);
      const minQty = Number(cfg.minQuantity ?? 0);
      const valText =
        amtType === "fixed" ? `${money(amt)} off order` : `${amt}% off order`;
      const reqText =
        minType === "none"
          ? "no minimum purchase"
          : minType === "quantity"
            ? `minimum ${minQty} items`
            : `minimum spend ${money(threshold)}`;
      return {
        discountTypeLabel: "Amount Off Order (Total Spend)",
        summary: `${valText} with ${reqText}`,
        details: {
          amountType: amtType,
          discountAmount: amt,
          minRequirementType: minType,
          minSubtotal: minType === "subtotal" ? threshold : null,
          minQuantity: minType === "quantity" ? minQty : null,
        },
      };
    }

    case "buy_x_for_y_discount": {
      const buyConditionType =
        cfg.buyConditionType === "amount" ? "amount" : "quantity";
      const buyQty = Number(cfg.buyQuantity ?? 1);
      const buyAmt = Number(cfg.buyAmount ?? 50);
      const getQty = Number(cfg.getQuantity ?? 1);
      const effectType = String(
        cfg.discountEffectType ||
          (Number(cfg.discountPercentage ?? 100) >= 100 ? "free" : "percentage"),
      );
      const pct = Number(cfg.discountPercentage ?? 100);
      const amtOff = Number(cfg.discountAmountOff ?? 0);
      const buyTitles = extractTitles(cfg.buyItems);
      const getTitles = extractTitles(cfg.getItems);
      const buyPart =
        buyConditionType === "amount"
          ? `Spend ${money(buyAmt)}`
          : `Buy ${buyQty}`;
      const buyTarget = buyTitles.length ? ` of ${buyTitles.join(", ")}` : "";
      const getTarget = getTitles.length ? ` of ${getTitles.join(", ")}` : "";
      const effectPart =
        effectType === "free"
          ? "Free"
          : effectType === "amount"
            ? `${money(amtOff)} off each`
            : `${pct}% off`;
      const maxUses = cfg.usesPerOrderLimit
        ? ` (max ${cfg.usesPerOrderLimit} uses/order)`
        : "";
      return {
        discountTypeLabel: "Buy X Get Y (BOGO)",
        summary: `${buyPart}${buyTarget}, Get ${getQty}${getTarget} ${effectPart}${maxUses}`,
        details: {
          buyConditionType,
          buyQuantity: buyConditionType === "quantity" ? buyQty : null,
          buyAmount: buyConditionType === "amount" ? buyAmt : null,
          buyTargets: buyTitles,
          getQuantity: getQty,
          getTargets: getTitles,
          discountEffectType: effectType,
          discountPercentage: effectType === "percentage" ? pct : effectType === "free" ? 100 : null,
          discountAmountOff: effectType === "amount" ? amtOff : null,
          usesPerOrderLimit: cfg.usesPerOrderLimit ?? null,
        },
      };
    }

    case "free_shipping": {
      const minType = String(cfg.minRequirementType || "subtotal");
      const threshold = Number(cfg.threshold ?? 0);
      const minQty = Number(cfg.minQuantity ?? 0);
      const dest =
        cfg.destinationType === "countries" && Array.isArray(cfg.countryCodes)
          ? `countries: ${(cfg.countryCodes as string[]).join(", ")}`
          : "all countries";
      const reqText =
        minType === "none"
          ? "no minimum purchase"
          : minType === "quantity"
            ? `minimum ${minQty} items`
            : `minimum spend ${money(threshold)}`;
      const cap =
        cfg.hasMaxShippingPrice && cfg.maximumShippingPrice
          ? `, up to ${money(cfg.maximumShippingPrice)} shipping rate`
          : "";
      return {
        discountTypeLabel: "Free Shipping",
        summary: `Free shipping (${dest}, ${reqText}${cap})`,
        details: {
          destinationType: cfg.destinationType || "all",
          countryCodes: cfg.countryCodes || [],
          minRequirementType: minType,
          minSubtotal: minType === "subtotal" ? threshold : null,
          minQuantity: minType === "quantity" ? minQty : null,
          maximumShippingPrice: cfg.hasMaxShippingPrice
            ? Number(cfg.maximumShippingPrice ?? 0)
            : null,
        },
      };
    }

    case "bulk_discount": {
      const tiers = Array.isArray(cfg.tiers)
        ? (cfg.tiers as Array<{ minQty: number; discount: number }>)
        : [];
      const tierText = tiers
        .map((t) => `${t.minQty}+ → ${t.discount}% off`)
        .join(", ");
      const targets = extractTitles(cfg.targets);
      return {
        discountTypeLabel: "Bulk Tiered Discount",
        summary: `Bulk tiers: ${tierText || "configured"}${targets.length ? ` on ${targets.join(", ")}` : ""}`,
        details: {
          tiers,
          appliesTo: cfg.appliesTo || "qualifying",
          targets,
        },
      };
    }

    case "free_products": {
      const threshold = Number(cfg.threshold ?? 0);
      const giftTitle = String(cfg.giftTitle || "Free Gift");
      return {
        discountTypeLabel: "Free Gift",
        summary: `Free gift (${giftTitle}) on orders over ${money(threshold)}`,
        details: {
          minSubtotal: threshold,
          giftTitle,
          autoAddToCart: cfg.autoAddToCart !== false,
        },
      };
    }

    case "bundle": {
      const mode = String(cfg.pricingMode || "percentage");
      const val = Number(cfg.discountValue ?? 15);
      const bundleTitles = extractTitles(cfg.items);
      const valText =
        mode === "fixed_price"
          ? `bundle price ${money(val)}`
          : mode === "fixed_off"
            ? `${money(val)} off bundle`
            : `${val}% off bundle`;
      return {
        discountTypeLabel: "Bundle Discount",
        summary: `${valText}${bundleTitles.length ? ` (${bundleTitles.join(" + ")})` : ""}`,
        details: {
          pricingMode: mode,
          discountValue: val,
          bundleItems: bundleTitles,
        },
      };
    }

    default:
      return {
        discountTypeLabel: c.discountType,
        summary: c.discountType,
        details: {},
      };
  }
}

  // 4c. Build full Sidekick summary payload (ALL campaign types & statuses + lifetime & 30-day analytics)
  const [allShopCampaigns, analytics30d, lifetimeRows] = await Promise.all([
    prisma.campaign.findMany({
      where: { shop },
      include: { items: true },
      orderBy: { startsAt: "desc" },
      take: 60,
    }),
    getMonthlyAnalytics(shop, 30),
    prisma.orderAttribution.groupBy({
      by: ["campaignId"],
      where: { shop, cancelled: false },
      _count: { _all: true },
      _sum: { revenue: true, discountTotal: true, itemsCount: true },
    }),
  ]);

  const lifetimeByCampaign = new Map(
    lifetimeRows.map((row) => [
      row.campaignId,
      {
        orders: row._count._all,
        unitsSold: row._sum.itemsCount ?? 0,
        revenue: Math.round((row._sum.revenue ?? 0) * 100) / 100,
        discountTotal: Math.round((row._sum.discountTotal ?? 0) * 100) / 100,
      },
    ]),
  );

  const sidekickSummary = {
    syncedAt: now.toISOString(),
    currencyCode,
    ianaTimezone,
    campaigns: allShopCampaigns.map((c) => {
      let cfg: Record<string, unknown> = {};
      try {
        cfg = JSON.parse(c.configJson || "{}");
      } catch {
        cfg = {};
      }
      const enriched = buildSidekickCampaignDetails(c, cfg, currencyCode);
      const lifetime = lifetimeByCampaign.get(c.id) ?? {
        orders: 0,
        unitsSold: 0,
        revenue: 0,
        discountTotal: 0,
      };
      return {
        id: c.id,
        saleCode: c.saleCode,
        name: c.name,
        discountType: c.discountType,
        discountTypeLabel: enriched.discountTypeLabel,
        summary: enriched.summary,
        details: enriched.details,
        status: computeCampaignStatus(c.startsAt, c.endsAt, c.status, now),
        startsAt: c.startsAt.toISOString(),
        endsAt: c.endsAt.toISOString(),
        discountMethod: cfg.discountMethod === "code" ? "code" : "automatic",
        discountCode: cfg.discountMethod === "code" ? cfg.discountCode : null,
        usageLimit: cfg.usageLimit ?? null,
        appliesOncePerCustomer: Boolean(cfg.appliesOncePerCustomer),
        combinesWith: {
          productDiscounts: cfg.combinesWithProductDiscounts !== false,
          orderDiscounts: cfg.combinesWithOrderDiscounts !== false,
          shippingDiscounts: cfg.combinesWithShippingDiscounts !== false,
        },
        itemsCount: c.items.length,
        shopifyDiscountId: c.shopifyDiscountId ?? null,
        lifetimePerformance: lifetime,
      };
    }),
    analytics: {
      window: analytics30d.monthLabel,
      currencyCode: analytics30d.currencyCode,
      totalRevenue: analytics30d.totalRevenue,
      totalDiscount: analytics30d.totalDiscount,
      totalOrders: analytics30d.totalOrders,
      totalItems: analytics30d.totalItems,
      activeCampaignsCount: analytics30d.activeCampaignsCount,
      scheduledCampaignsCount: analytics30d.scheduledCampaignsCount,
      topProducts: analytics30d.topProducts.slice(0, 5),
      topCampaigns: analytics30d.campaignBreakdown.slice(0, 10),
    },
  };

  // 5a. Write App-Data metafields on currentAppInstallation first (guaranteed readable
  //     in OS 2.0 Theme App Extensions via `app.metafields.sale_scheduler.*`).
  if (appInstallationId) {
    const appMfRes = await admin.graphql(SET_METAFIELDS_MUTATION, {
      variables: {
        metafields: [
          {
            ownerId: appInstallationId,
            namespace: "sale_scheduler",
            key: "active_rules",
            type: "json",
            value: JSON.stringify(payload),
          },
          {
            ownerId: appInstallationId,
            namespace: "sale_scheduler",
            key: "display_settings",
            type: "json",
            value: JSON.stringify(displaySettings),
          },
        ],
      },
    });
    const appMfJson = (await appMfRes.json()) as {
      data?: { metafieldsSet?: { userErrors?: Array<{ message: string }> } };
    };
    const appMfErrors = appMfJson.data?.metafieldsSet?.userErrors ?? [];
    if (appMfErrors.length > 0) {
      warnings.push(
        ...appMfErrors.map((e) => `App metafield: ${e.message}`),
      );
    }
  }

  // 5b. Write Shop metafields for Sidekick (`$app:sale_scheduler.sidekick_summary`)
  const shopMetafieldsRes = await admin.graphql(SET_METAFIELDS_MUTATION, {
    variables: {
      metafields: [
        {
          ownerId: shopId,
          namespace: "$app:sale_scheduler",
          key: "active_rules",
          type: "json",
          value: JSON.stringify(payload),
        },
        {
          ownerId: shopId,
          namespace: "$app:sale_scheduler",
          key: "display_settings",
          type: "json",
          value: JSON.stringify(displaySettings),
        },
        {
          ownerId: shopId,
          namespace: "$app:sale_scheduler",
          key: "sidekick_summary",
          type: "json",
          value: JSON.stringify(sidekickSummary),
        },
      ],
    },
  });
  const shopMfJson = (await shopMetafieldsRes.json()) as {
    data?: { metafieldsSet?: { userErrors?: Array<{ message: string }> } };
  };
  const mfErrors = shopMfJson.data?.metafieldsSet?.userErrors ?? [];
  if (mfErrors.length > 0) {
    warnings.push(...mfErrors.map((e) => `Shop metafield: ${e.message}`));
  }

  // 6. Clean up legacy single-node app discount if present (each campaign now creates
  //    its own native Shopify Discount directly in Shopify's Discounts section).
  if (settings.shopifyDiscountId) {
    try {
      await admin.graphql(DELETE_LEGACY_DISCOUNT_MUTATION, {
        variables: { id: settings.shopifyDiscountId },
      });
    } catch {
      // ignore if already deleted
    }
    await prisma.shopSettings.update({
      where: { shop },
      data: { shopifyDiscountId: null },
    });
  }

  return {
    synced: true,
    discountId: null,
    rulesCount: payload.rules.length,
    warnings,
  };
}
