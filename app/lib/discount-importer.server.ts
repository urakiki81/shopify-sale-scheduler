import crypto from "node:crypto";
import prisma from "../db.server";
import type { AdminGraphQLClient } from "./metafield-sync.server";
import { syncShopMetafieldsAndDiscountFunction } from "./metafield-sync.server";
import { syncCampaignToShopifyDiscount } from "./native-discounts.server";
import {
  computeCampaignStatus,
  type BogoItemTarget,
  type DiscountType,
  type SimpleSaleItemInput,
} from "./types";

const DISCOUNT_ITEMS_FRAGMENT = `
  __typename
  ... on AllDiscountItems {
    allItems
  }
  ... on DiscountProducts {
    products(first: 25) {
      nodes {
        id
        title
        totalVariants
        featuredMedia {
          preview {
            image { url }
          }
        }
        collections(first: 1) {
          nodes { id title }
        }
        variants(first: 20) {
          nodes { id title sku price }
        }
      }
    }
    productVariants(first: 40) {
      nodes {
        id
        title
        sku
        price
        product {
          id
          title
          totalVariants
          featuredMedia {
            preview {
              image { url }
            }
          }
          collections(first: 1) {
            nodes { id title }
          }
        }
      }
    }
  }
  ... on DiscountCollections {
    collections(first: 15) {
      nodes {
        id
        title
        image { url }
        products(first: 25) {
          nodes {
            id
            title
            featuredMedia {
              preview {
                image { url }
              }
            }
            variants(first: 10) {
              nodes { id title sku price }
            }
          }
        }
      }
    }
  }
`;

const MIN_REQUIREMENT_FRAGMENT = `
  __typename
  ... on DiscountMinimumSubtotal {
    greaterThanOrEqualToSubtotal { amount }
  }
  ... on DiscountMinimumQuantity {
    greaterThanOrEqualToQuantity
  }
`;

const COMBINES_WITH_FRAGMENT = `
  productDiscounts
  orderDiscounts
  shippingDiscounts
`;

const FULL_DISCOUNT_NODE_QUERY = `#graphql
  query FullDiscountNodeForImport($id: ID!) {
    discountNode(id: $id) {
      id
      discount {
        __typename
        ... on DiscountAutomaticBasic {
          title
          status
          startsAt
          endsAt
          combinesWith { ${COMBINES_WITH_FRAGMENT} }
          minimumRequirement { ${MIN_REQUIREMENT_FRAGMENT} }
          customerGets {
            appliesOnOneTimePurchase
            appliesOnSubscription
            value {
              __typename
              ... on DiscountPercentage { percentage }
              ... on DiscountAmount { amount { amount } }
            }
            items { ${DISCOUNT_ITEMS_FRAGMENT} }
          }
        }
        ... on DiscountCodeBasic {
          title
          status
          startsAt
          endsAt
          usageLimit
          appliesOncePerCustomer
          codes(first: 1) { nodes { code } }
          combinesWith { ${COMBINES_WITH_FRAGMENT} }
          minimumRequirement { ${MIN_REQUIREMENT_FRAGMENT} }
          customerGets {
            appliesOnOneTimePurchase
            appliesOnSubscription
            value {
              __typename
              ... on DiscountPercentage { percentage }
              ... on DiscountAmount { amount { amount } }
            }
            items { ${DISCOUNT_ITEMS_FRAGMENT} }
          }
        }
        ... on DiscountAutomaticBxgy {
          title
          status
          startsAt
          endsAt
          usesPerOrderLimit
          combinesWith { ${COMBINES_WITH_FRAGMENT} }
          customerBuys {
            value {
              __typename
              ... on DiscountQuantity { quantity }
              ... on DiscountPurchaseAmount { amount }
            }
            items { ${DISCOUNT_ITEMS_FRAGMENT} }
          }
          customerGets {
            appliesOnOneTimePurchase
            appliesOnSubscription
            value {
              __typename
              ... on DiscountOnQuantity {
                quantity { quantity }
                effect {
                  __typename
                  ... on DiscountPercentage { percentage }
                  ... on DiscountAmount { amount { amount } }
                }
              }
            }
            items { ${DISCOUNT_ITEMS_FRAGMENT} }
          }
        }
        ... on DiscountCodeBxgy {
          title
          status
          startsAt
          endsAt
          usageLimit
          appliesOncePerCustomer
          usesPerOrderLimit
          codes(first: 1) { nodes { code } }
          combinesWith { ${COMBINES_WITH_FRAGMENT} }
          customerBuys {
            value {
              __typename
              ... on DiscountQuantity { quantity }
              ... on DiscountPurchaseAmount { amount }
            }
            items { ${DISCOUNT_ITEMS_FRAGMENT} }
          }
          customerGets {
            appliesOnOneTimePurchase
            appliesOnSubscription
            value {
              __typename
              ... on DiscountOnQuantity {
                quantity { quantity }
                effect {
                  __typename
                  ... on DiscountPercentage { percentage }
                  ... on DiscountAmount { amount { amount } }
                }
              }
            }
            items { ${DISCOUNT_ITEMS_FRAGMENT} }
          }
        }
        ... on DiscountAutomaticFreeShipping {
          title
          status
          startsAt
          endsAt
          appliesOnOneTimePurchase
          appliesOnSubscription
          maximumShippingPrice { amount }
          combinesWith { ${COMBINES_WITH_FRAGMENT} }
          minimumRequirement { ${MIN_REQUIREMENT_FRAGMENT} }
          destinationSelection {
            __typename
            ... on DiscountCountryAll { allCountries }
            ... on DiscountCountries { countries }
          }
        }
        ... on DiscountCodeFreeShipping {
          title
          status
          startsAt
          endsAt
          usageLimit
          appliesOncePerCustomer
          appliesOnOneTimePurchase
          appliesOnSubscription
          codes(first: 1) { nodes { code } }
          maximumShippingPrice { amount }
          combinesWith { ${COMBINES_WITH_FRAGMENT} }
          minimumRequirement { ${MIN_REQUIREMENT_FRAGMENT} }
          destinationSelection {
            __typename
            ... on DiscountCountryAll { allCountries }
            ... on DiscountCountries { countries }
          }
        }
        ... on DiscountAutomaticApp {
          title
          status
          startsAt
          endsAt
        }
        ... on DiscountCodeApp {
          title
          status
          startsAt
          endsAt
          codes(first: 1) { nodes { code } }
        }
      }
    }
  }
`;

const LIST_SHOPIFY_DISCOUNT_IDS_QUERY = `#graphql
  query ListShopifyDiscountNodesForImport {
    discountNodes(first: 100, reverse: true) {
      nodes {
        id
        discount {
          __typename
          ... on DiscountAutomaticBasic { status endsAt }
          ... on DiscountCodeBasic { status endsAt }
          ... on DiscountAutomaticBxgy { status endsAt }
          ... on DiscountCodeBxgy { status endsAt }
          ... on DiscountAutomaticFreeShipping { status endsAt }
          ... on DiscountCodeFreeShipping { status endsAt }
        }
      }
    }
  }
`;

const VERIFY_DISCOUNT_NODES_QUERY = `#graphql
  query VerifyDiscountNodesExist($ids: [ID!]!) {
    nodes(ids: $ids) {
      id
      __typename
    }
  }
`;

interface RawDiscountItems {
  __typename?: string;
  allItems?: boolean;
  products?: {
    nodes?: Array<{
      id: string;
      title: string;
      totalVariants?: number;
      featuredMedia?: { preview?: { image?: { url?: string } } } | null;
      collections?: { nodes?: Array<{ id: string; title: string }> };
      variants?: {
        nodes?: Array<{
          id: string;
          title: string;
          sku?: string | null;
          price: string;
        }>;
      };
    }>;
  };
  productVariants?: {
    nodes?: Array<{
      id: string;
      title: string;
      sku?: string | null;
      price: string;
      product: {
        id: string;
        title: string;
        totalVariants?: number;
        featuredMedia?: { preview?: { image?: { url?: string } } } | null;
        collections?: { nodes?: Array<{ id: string; title: string }> };
      };
    }>;
  };
  collections?: {
    nodes?: Array<{
      id: string;
      title: string;
      image?: { url?: string } | null;
      products?: {
        nodes?: Array<{
          id: string;
          title: string;
          featuredMedia?: { preview?: { image?: { url?: string } } } | null;
          variants?: {
            nodes?: Array<{
              id: string;
              title: string;
              sku?: string | null;
              price: string;
            }>;
          };
        }>;
      };
    }>;
  };
}

function generateSaleCode(): string {
  return `wss_${crypto.randomBytes(5).toString("hex")}`;
}

function extractSimpleItems(
  rawItems: RawDiscountItems | undefined,
  discountMode: "percentage" | "fixed_off",
  discountValue: number,
): {
  items: SimpleSaleItemInput[];
  collectionTitles: Record<string, string>;
} {
  const seenVariants = new Set<string>();
  const items: SimpleSaleItemInput[] = [];
  const collectionTitles: Record<string, string> = {};

  const computeSale = (reg: number) => {
    const next =
      discountMode === "percentage"
        ? reg * (1 - Math.min(100, Math.max(0, discountValue)) / 100)
        : Math.max(0, reg - Math.max(0, discountValue));
    return Math.round(next * 100) / 100;
  };

  const pushVariant = (entry: {
    productId: string;
    variantId: string;
    productTitle: string;
    variantTitle: string;
    sku: string;
    imageUrl: string;
    price: string;
    collectionId?: string | null;
    collectionTitle?: string;
  }) => {
    if (seenVariants.has(entry.variantId)) return;
    seenVariants.add(entry.variantId);
    const regularPrice = parseFloat(entry.price || "0") || 0;
    if (entry.collectionId && entry.collectionTitle) {
      collectionTitles[entry.collectionId] = entry.collectionTitle;
    }
    items.push({
      productId: entry.productId,
      variantId: entry.variantId,
      productTitle: entry.productTitle,
      variantTitle:
        entry.variantTitle === "Default Title" ? "" : entry.variantTitle,
      sku: entry.sku,
      imageUrl: entry.imageUrl,
      regularPrice,
      salePrice: computeSale(regularPrice),
      collectionId: entry.collectionId ?? null,
      collectionTitle: entry.collectionTitle,
    });
  };

  if (rawItems?.__typename === "DiscountProducts") {
    for (const p of rawItems.products?.nodes ?? []) {
      const col = p.collections?.nodes?.[0];
      const imageUrl = p.featuredMedia?.preview?.image?.url ?? "";
      for (const v of p.variants?.nodes ?? []) {
        pushVariant({
          productId: p.id,
          variantId: v.id,
          productTitle: p.title,
          variantTitle: v.title,
          sku: v.sku ?? "",
          imageUrl,
          price: v.price,
          collectionId: col?.id ?? null,
          collectionTitle: col?.title,
        });
      }
    }
    for (const v of rawItems.productVariants?.nodes ?? []) {
      const col = v.product.collections?.nodes?.[0];
      const imageUrl = v.product.featuredMedia?.preview?.image?.url ?? "";
      pushVariant({
        productId: v.product.id,
        variantId: v.id,
        productTitle: v.product.title,
        variantTitle: v.title,
        sku: v.sku ?? "",
        imageUrl,
        price: v.price,
        collectionId: col?.id ?? null,
        collectionTitle: col?.title,
      });
    }
  } else if (rawItems?.__typename === "DiscountCollections") {
    for (const col of rawItems.collections?.nodes ?? []) {
      collectionTitles[col.id] = col.title;
      for (const p of col.products?.nodes ?? []) {
        const imageUrl = p.featuredMedia?.preview?.image?.url ?? "";
        for (const v of p.variants?.nodes ?? []) {
          pushVariant({
            productId: p.id,
            variantId: v.id,
            productTitle: p.title,
            variantTitle: v.title,
            sku: v.sku ?? "",
            imageUrl,
            price: v.price,
            collectionId: col.id,
            collectionTitle: col.title,
          });
        }
      }
    }
  }

  return { items, collectionTitles };
}

function extractBogoTargets(
  rawItems: RawDiscountItems | undefined,
  qty: number,
): { mode: "products" | "collections"; targets: BogoItemTarget[] } {
  if (rawItems?.__typename === "DiscountCollections") {
    return {
      mode: "collections",
      targets: (rawItems.collections?.nodes ?? []).map((c) => ({
        type: "collection",
        id: c.id,
        title: c.title,
        imageUrl: c.image?.url ?? "",
        qty,
      })),
    };
  }

  const byProduct = new Map<string, BogoItemTarget>();

  for (const p of rawItems?.products?.nodes ?? []) {
    const vIds = (p.variants?.nodes ?? []).map((v) => v.id);
    byProduct.set(p.id, {
      type: "product",
      id: p.id,
      title: p.title,
      imageUrl: p.featuredMedia?.preview?.image?.url ?? "",
      qty,
      variantIds: vIds,
      totalVariantsCount: p.totalVariants ?? vIds.length,
    });
  }

  for (const v of rawItems?.productVariants?.nodes ?? []) {
    const existing = byProduct.get(v.product.id);
    if (existing) {
      const nextIds = Array.from(
        new Set([...(existing.variantIds ?? []), v.id]),
      );
      existing.variantIds = nextIds;
    } else {
      byProduct.set(v.product.id, {
        type: "product",
        id: v.product.id,
        title: v.product.title,
        imageUrl: v.product.featuredMedia?.preview?.image?.url ?? "",
        qty,
        variantIds: [v.id],
        totalVariantsCount: v.product.totalVariants ?? 1,
      });
    }
  }

  return {
    mode: "products",
    targets: Array.from(byProduct.values()),
  };
}

function extractMinRequirement(req: {
  __typename?: string;
  greaterThanOrEqualToSubtotal?: { amount?: string } | null;
  greaterThanOrEqualToQuantity?: string | number | null;
} | null | undefined): {
  minRequirementType: "none" | "subtotal" | "quantity";
  threshold: number;
  minQuantity: number;
} {
  if (req?.__typename === "DiscountMinimumSubtotal") {
    return {
      minRequirementType: "subtotal",
      threshold: parseFloat(req.greaterThanOrEqualToSubtotal?.amount || "0") || 0,
      minQuantity: 2,
    };
  }
  if (req?.__typename === "DiscountMinimumQuantity") {
    return {
      minRequirementType: "quantity",
      threshold: 0,
      minQuantity: Number(req.greaterThanOrEqualToQuantity || 1) || 1,
    };
  }
  return {
    minRequirementType: "none",
    threshold: 0,
    minQuantity: 2,
  };
}

/**
 * Imports or updates a single native Shopify Discount node into OtterWP's Campaign table.
 * Handles discounts created or edited in Shopify Admin -> Discounts or via Sidekick's
 * built-in Store Changes flow so the calendar stays 100% two-way synced.
 */
export async function importShopifyDiscountById(
  shop: string,
  admin: AdminGraphQLClient,
  discountGid: string,
  options?: { skipMetafieldSync?: boolean },
): Promise<{ action: "created" | "updated" | "skipped"; campaignId?: string }> {
  const res = await admin.graphql(FULL_DISCOUNT_NODE_QUERY, {
    variables: { id: discountGid },
  });
  const json = (await res.json()) as {
    data?: {
      discountNode?: {
        id: string;
        discount?: Record<string, unknown>;
      } | null;
    };
  };

  const node = json.data?.discountNode?.discount;
  if (!node) return { action: "skipped" };

  const typename = String(node.__typename || "");
  const title = String(node.title || "Shopify Discount").trim();
  const statusStr = String(node.status || "");
  const startsAt = node.startsAt ? new Date(String(node.startsAt)) : new Date();
  const hasExplicitEnd = Boolean(node.endsAt);

  // Check if already linked to an OtterWP campaign
  const existing = await prisma.campaign.findFirst({
    where: { shop, shopifyDiscountId: discountGid },
    include: { items: true },
  });

  // Compute endsAt (for open-ended Shopify discounts without endsAt, keep existing end or +7 days)
  const endsAt = hasExplicitEnd
    ? new Date(String(node.endsAt))
    : existing && existing.endsAt > startsAt
      ? existing.endsAt
      : new Date(startsAt.getTime() + 7 * 24 * 60 * 60 * 1000);

  const now = new Date();
  let nextStatus = computeCampaignStatus(
    startsAt,
    endsAt,
    existing?.status === "paused" && statusStr !== "ACTIVE"
      ? "paused"
      : "scheduled",
    now,
  );
  if (statusStr === "EXPIRED" && endsAt <= now) {
    nextStatus = "ended";
  } else if (statusStr === "ACTIVE" && existing?.status === "paused") {
    nextStatus = "active";
  }

  // If it's an App Function discount (`DiscountAutomaticApp` / `DiscountCodeApp`),
  // only update dates/title/status if already tracked by OtterWP (never import foreign apps).
  if (typename === "DiscountAutomaticApp" || typename === "DiscountCodeApp") {
    if (!existing) return { action: "skipped" };
    const changed =
      title !== existing.name ||
      Math.abs(startsAt.getTime() - existing.startsAt.getTime()) > 1000 ||
      Math.abs(endsAt.getTime() - existing.endsAt.getTime()) > 1000 ||
      nextStatus !== existing.status;

    if (!changed) return { action: "skipped", campaignId: existing.id };

    await prisma.campaign.update({
      where: { id: existing.id },
      data: { name: title, startsAt, endsAt, status: nextStatus },
    });
    if (!options?.skipMetafieldSync) {
      await syncShopMetafieldsAndDiscountFunction(shop, admin).catch(() => {});
    }
    return { action: "updated", campaignId: existing.id };
  }

  // Race guard: if OtterWP itself just saved this campaign milliseconds ago and
  // hasn't finished writing shopifyDiscountId yet, don't create a duplicate row.
  if (!existing) {
    const recentUnlinked = await prisma.campaign.findFirst({
      where: {
        shop,
        shopifyDiscountId: null,
        name: title,
        updatedAt: { gte: new Date(Date.now() - 15_000) },
      },
    });
    if (recentUnlinked) {
      return { action: "skipped", campaignId: recentUnlinked.id };
    }
  }

  const isCode = typename.startsWith("DiscountCode");
  const codesObj = node.codes as { nodes?: Array<{ code?: string }> } | undefined;
  const discountCode = isCode ? String(codesObj?.nodes?.[0]?.code || "") : "";
  const usageLimit =
    isCode && node.usageLimit ? Number(node.usageLimit) : null;
  const appliesOncePerCustomer = Boolean(isCode && node.appliesOncePerCustomer);
  const combines = (node.combinesWith as Record<string, boolean> | undefined) ?? {};

  const sharedConfig: Record<string, unknown> = {
    discountMethod: isCode ? "code" : "automatic",
    discountCode,
    usageLimit,
    appliesOncePerCustomer,
    combinesWithProductDiscounts: combines.productDiscounts !== false,
    combinesWithOrderDiscounts: combines.orderDiscounts !== false,
    combinesWithShippingDiscounts: combines.shippingDiscounts !== false,
    ...(hasExplicitEnd ? {} : { openEndedInShopify: true }),
  };

  let discountType: DiscountType = "simple";
  let shopifyDiscountKind = isCode ? "code_basic" : "automatic_basic";
  let config: Record<string, unknown> = { ...sharedConfig };
  let simpleItems: SimpleSaleItemInput[] | null = null;

  if (typename === "DiscountAutomaticBasic" || typename === "DiscountCodeBasic") {
    const gets = (node.customerGets as Record<string, unknown> | undefined) ?? {};
    const valObj = (gets.value as Record<string, unknown> | undefined) ?? {};
    const rawItems = gets.items as RawDiscountItems | undefined;
    const minReq = extractMinRequirement(
      node.minimumRequirement as Parameters<typeof extractMinRequirement>[0],
    );

    const isPct = valObj.__typename === "DiscountPercentage";
    const pctVal = isPct
      ? Math.round(Number(valObj.percentage || 0) * 10000) / 100
      : 0;
    const fixedAmt = !isPct
      ? parseFloat(
          String(
            (valObj.amount as { amount?: string } | undefined)?.amount || "0",
          ),
        ) || 0
      : 0;

    if (rawItems?.__typename === "AllDiscountItems") {
      discountType = "total_spend";
      shopifyDiscountKind = isCode ? "code_basic" : "automatic_basic";
      config = {
        ...sharedConfig,
        amountType: isPct ? "percentage" : "fixed",
        discountAmount: isPct ? pctVal : fixedAmt,
        minRequirementType: minReq.minRequirementType,
        threshold: minReq.threshold,
        minQuantity: minReq.minQuantity,
        appliesOnOneTimePurchase: gets.appliesOnOneTimePurchase !== false,
        appliesOnSubscription: gets.appliesOnSubscription === true,
      };
    } else {
      discountType = "simple";
      shopifyDiscountKind = isCode ? "code_basic" : "automatic_basic";
      const dMode = isPct ? "percentage" : "fixed_off";
      const dVal = isPct ? pctVal : fixedAmt;
      const extracted = extractSimpleItems(rawItems, dMode, dVal);
      simpleItems = extracted.items;
      config = {
        ...sharedConfig,
        deliveryMode: "native_discount",
        discountMode: dMode,
        discountValue: dVal,
        collectionTitles: extracted.collectionTitles,
      };
    }
  } else if (
    typename === "DiscountAutomaticBxgy" ||
    typename === "DiscountCodeBxgy"
  ) {
    discountType = "buy_x_for_y_discount";
    shopifyDiscountKind = isCode ? "code_bxgy" : "automatic_bxgy";
    const buys = (node.customerBuys as Record<string, unknown> | undefined) ?? {};
    const buyVal = (buys.value as Record<string, unknown> | undefined) ?? {};
    const buyIsAmount = buyVal.__typename === "DiscountPurchaseAmount";
    const buyQuantity = buyIsAmount ? 1 : Number(buyVal.quantity || 1) || 1;
    const buyAmount = buyIsAmount ? parseFloat(String(buyVal.amount || "50")) || 50 : 50;
    const buyExtracted = extractBogoTargets(
      buys.items as RawDiscountItems | undefined,
      buyQuantity,
    );

    const gets = (node.customerGets as Record<string, unknown> | undefined) ?? {};
    const getVal = (gets.value as Record<string, unknown> | undefined) ?? {};
    const getQtyObj = getVal.quantity as { quantity?: string | number } | undefined;
    const getQuantity = Number(getQtyObj?.quantity || 1) || 1;
    const effect = (getVal.effect as Record<string, unknown> | undefined) ?? {};
    let discountEffectType: "free" | "percentage" | "amount" = "free";
    let discountPercentage = 100;
    let discountAmountOff = 0;
    if (effect.__typename === "DiscountPercentage") {
      const pct = Math.round(Number(effect.percentage || 1) * 10000) / 100;
      if (pct >= 99.99) {
        discountEffectType = "free";
        discountPercentage = 100;
      } else {
        discountEffectType = "percentage";
        discountPercentage = pct;
      }
    } else if (effect.__typename === "DiscountAmount") {
      discountEffectType = "amount";
      discountPercentage = 100;
      discountAmountOff =
        parseFloat(
          String(
            (effect.amount as { amount?: string } | undefined)?.amount || "0",
          ),
        ) || 0;
    }

    const getExtracted = extractBogoTargets(
      gets.items as RawDiscountItems | undefined,
      getQuantity,
    );

    config = {
      ...sharedConfig,
      buyConditionType: buyIsAmount ? "amount" : "quantity",
      buyQuantity,
      buyAmount,
      buyTargetMode: buyExtracted.mode,
      buyItems: buyExtracted.targets,
      getQuantity,
      getTargetMode: getExtracted.mode,
      getItems: getExtracted.targets,
      discountEffectType,
      discountPercentage,
      discountAmountOff,
      usesPerOrderLimit: node.usesPerOrderLimit
        ? Number(node.usesPerOrderLimit)
        : null,
      appliesOnOneTimePurchase: gets.appliesOnOneTimePurchase !== false,
      appliesOnSubscription: gets.appliesOnSubscription === true,
    };
  } else if (
    typename === "DiscountAutomaticFreeShipping" ||
    typename === "DiscountCodeFreeShipping"
  ) {
    discountType = "free_shipping";
    shopifyDiscountKind = isCode
      ? "code_free_shipping"
      : "automatic_free_shipping";
    const dest =
      (node.destinationSelection as {
        __typename?: string;
        countries?: string[];
      } | null) ?? null;
    const minReq = extractMinRequirement(
      node.minimumRequirement as Parameters<typeof extractMinRequirement>[0],
    );
    const maxShipAmt = (
      node.maximumShippingPrice as { amount?: string } | null | undefined
    )?.amount;
    const hasMaxShippingPrice = Boolean(maxShipAmt && parseFloat(maxShipAmt) > 0);

    config = {
      ...sharedConfig,
      destinationType:
        dest?.__typename === "DiscountCountries" ? "countries" : "all",
      countryCodes:
        dest?.__typename === "DiscountCountries" && Array.isArray(dest.countries)
          ? dest.countries
          : [],
      hasMaxShippingPrice,
      maximumShippingPrice: hasMaxShippingPrice ? parseFloat(maxShipAmt!) : 25,
      minRequirementType: minReq.minRequirementType,
      threshold: minReq.threshold,
      minQuantity: minReq.minQuantity,
      appliesOnOneTimePurchase: node.appliesOnOneTimePurchase !== false,
      appliesOnSubscription: node.appliesOnSubscription === true,
    };
  } else {
    return { action: "skipped" };
  }

  if (existing) {
    // Preserve custom notice / exclusions if the merchant added them in OtterWP
    let existingCfg: Record<string, unknown> = {};
    try {
      existingCfg = JSON.parse(existing.configJson || "{}");
    } catch {
      existingCfg = {};
    }
    const mergedConfig: Record<string, unknown> = {
      ...existingCfg,
      ...config,
    };
    const nextConfigJson = JSON.stringify(mergedConfig);

    const changed =
      title !== existing.name ||
      Math.abs(startsAt.getTime() - existing.startsAt.getTime()) > 1000 ||
      Math.abs(endsAt.getTime() - existing.endsAt.getTime()) > 1000 ||
      nextStatus !== existing.status ||
      nextConfigJson !== existing.configJson;

    if (!changed) {
      return { action: "skipped", campaignId: existing.id };
    }

    await prisma.campaign.update({
      where: { id: existing.id },
      data: {
        name: title,
        startsAt,
        endsAt,
        status: nextStatus,
        configJson: nextConfigJson,
        shopifyDiscountKind,
      },
    });

    if (simpleItems && simpleItems.length > 0) {
      await prisma.simpleSaleItem.deleteMany({
        where: { campaignId: existing.id },
      });
      await prisma.simpleSaleItem.createMany({
        data: simpleItems.map((i) => ({
          shop,
          campaignId: existing.id,
          productId: i.productId,
          variantId: i.variantId,
          productTitle: i.productTitle,
          variantTitle: i.variantTitle ?? "",
          sku: i.sku ?? "",
          imageUrl: i.imageUrl ?? "",
          regularPrice: i.regularPrice,
          salePrice: i.salePrice,
          collectionId: i.collectionId ?? null,
        })),
      });
    }

    if (!options?.skipMetafieldSync) {
      await syncShopMetafieldsAndDiscountFunction(shop, admin).catch(() => {});
    }
    return { action: "updated", campaignId: existing.id };
  }

  // Create brand-new campaign on the OtterWP calendar
  const created = await prisma.campaign.create({
    data: {
      shop,
      saleCode: generateSaleCode(),
      name: title,
      discountType,
      status: nextStatus,
      startsAt,
      endsAt,
      configJson: JSON.stringify(config),
      shopifyDiscountId: discountGid,
      shopifyDiscountKind,
      items:
        simpleItems && simpleItems.length > 0
          ? {
              create: simpleItems.map((i) => ({
                shop,
                productId: i.productId,
                variantId: i.variantId,
                productTitle: i.productTitle,
                variantTitle: i.variantTitle ?? "",
                sku: i.sku ?? "",
                imageUrl: i.imageUrl ?? "",
                regularPrice: i.regularPrice,
                salePrice: i.salePrice,
                collectionId: i.collectionId ?? null,
              })),
            }
          : undefined,
    },
  });

  if (!options?.skipMetafieldSync) {
    await syncShopMetafieldsAndDiscountFunction(shop, admin).catch(() => {});
  }

  return { action: "created", campaignId: created.id };
}

/**
 * Scans Shopify Admin -> Discounts and imports any active or scheduled native discounts
 * that are not yet tracked on the OtterWP calendar (e.g., created manually in Shopify
 * or published via Sidekick's built-in Store Changes card).
 */
export async function importMissingShopifyDiscounts(
  shop: string,
  admin: AdminGraphQLClient,
): Promise<{ importedCount: number }> {
  const res = await admin.graphql(LIST_SHOPIFY_DISCOUNT_IDS_QUERY);
  const json = (await res.json()) as {
    data?: {
      discountNodes?: {
        nodes?: Array<{
          id: string;
          discount?: {
            __typename?: string;
            status?: string;
            endsAt?: string | null;
          };
        }>;
      };
    };
  };

  const nodes = json.data?.discountNodes?.nodes ?? [];
  if (nodes.length === 0) return { importedCount: 0 };

  const existingRows = await prisma.campaign.findMany({
    where: { shop, shopifyDiscountId: { not: null } },
    select: { shopifyDiscountId: true },
  });
  const linkedIds = new Set(
    existingRows.map((r) => r.shopifyDiscountId).filter(Boolean),
  );

  const supportedTypes = new Set([
    "DiscountAutomaticBasic",
    "DiscountCodeBasic",
    "DiscountAutomaticBxgy",
    "DiscountCodeBxgy",
    "DiscountAutomaticFreeShipping",
    "DiscountCodeFreeShipping",
  ]);

  let importedCount = 0;
  const thirtyDaysAgo = Date.now() - 30 * 24 * 60 * 60 * 1000;

  for (const node of nodes) {
    if (linkedIds.has(node.id)) continue;
    const type = node.discount?.__typename || "";
    if (!supportedTypes.has(type)) continue;

    // Skip ancient expired discounts (older than 30 days)
    if (
      node.discount?.status === "EXPIRED" &&
      node.discount?.endsAt &&
      new Date(node.discount.endsAt).getTime() < thirtyDaysAgo
    ) {
      continue;
    }

    try {
      const result = await importShopifyDiscountById(shop, admin, node.id, {
        skipMetafieldSync: true,
      });
      if (result.action === "created") {
        importedCount++;
      }
    } catch (err) {
      console.error(
        `[discount-importer] Failed to import ${node.id} for ${shop}:`,
        err,
      );
    }
  }

  if (importedCount > 0) {
    await syncShopMetafieldsAndDiscountFunction(shop, admin).catch(() => {});
  }

  return { importedCount };
}

/**
 * Returns true if a campaign is backed by an app-owned Shopify Function discount
 * (which Shopify automatically deletes whenever a merchant uninstalls the app).
 */
export function isAppFunctionCampaign(campaign: {
  discountType: string;
  shopifyDiscountKind: string | null;
  configJson: string;
}): boolean {
  if (
    campaign.shopifyDiscountKind === "app_function" ||
    campaign.shopifyDiscountKind === "app_code_function"
  ) {
    return true;
  }
  if (
    campaign.discountType === "bulk_discount" ||
    campaign.discountType === "free_products" ||
    campaign.discountType === "bundle"
  ) {
    return true;
  }
  if (campaign.discountType === "ai_create_sale") {
    try {
      const cfg = JSON.parse(campaign.configJson || "{}") as Record<
        string,
        unknown
      >;
      if (cfg.deliveryMode === "catalog_price") return false;
    } catch {
      // default native/function mode
    }
    return true;
  }
  return false;
}

export interface ReconcileDiscountsSummary {
  verifiedCount: number;
  recreatedCount: number;
  unlinkedCount: number;
  deletedCount: number;
  importedCount: number;
}

const reconcileInFlight = new Map<string, Promise<ReconcileDiscountsSummary>>();

/**
 * Full two-way reconciliation between OtterWP's stored campaigns and Shopify Admin -> Discounts:
 *  1. Verifies every stored `shopifyDiscountId` actually exists in Shopify Admin via `nodes(ids)`.
 *  2. For app-owned Function discounts (Bulk, Free Gift, Auto Sale, Bundle) that Shopify
 *     automatically deletes on app uninstall: clears the dead GID and, if the campaign has not
 *     ended and billing allows it, re-creates the discount in Shopify Admin so both platforms match.
 *  3. For native Shopify discounts that were deleted directly in Shopify Admin while uninstalled:
 *     removes stale campaigns (or unlinks if they hold order analytics history).
 *  4. Imports any native Shopify discounts missing from OtterWP.
 *
 * Protected by a per-shop in-flight lock so concurrent route loaders never double-create discounts.
 */
export function reconcileShopifyDiscounts(
  shop: string,
  admin: AdminGraphQLClient,
  options?: { canCreateDiscounts?: boolean },
): Promise<ReconcileDiscountsSummary> {
  const existing = reconcileInFlight.get(shop);
  if (existing) return existing;

  const task = runReconcileShopifyDiscounts(shop, admin, options).finally(() => {
    reconcileInFlight.delete(shop);
  });
  reconcileInFlight.set(shop, task);
  return task;
}

async function runReconcileShopifyDiscounts(
  shop: string,
  admin: AdminGraphQLClient,
  options?: { canCreateDiscounts?: boolean },
): Promise<ReconcileDiscountsSummary> {
  const canCreateDiscounts = options?.canCreateDiscounts !== false;
  const now = new Date();

  const campaigns = await prisma.campaign.findMany({
    where: { shop },
    include: { items: true },
    orderBy: { startsAt: "asc" },
  });

  // 1. Verify all currently stored shopifyDiscountIds against Shopify Admin in batches of 100
  const linkedIds = Array.from(
    new Set(
      campaigns
        .map((c) => c.shopifyDiscountId)
        .filter((id): id is string => Boolean(id)),
    ),
  );

  const existingInShopify = new Set<string>();
  let verificationSucceeded = true;

  for (let i = 0; i < linkedIds.length; i += 100) {
    const batch = linkedIds.slice(i, i + 100);
    try {
      const res = await admin.graphql(VERIFY_DISCOUNT_NODES_QUERY, {
        variables: { ids: batch },
      });
      const json = (await res.json()) as {
        data?: { nodes?: Array<{ id?: string } | null> };
        errors?: Array<{ message: string }>;
      };
      if (json.errors?.length && !json.data?.nodes) {
        verificationSucceeded = false;
        break;
      }
      for (const node of json.data?.nodes ?? []) {
        if (node?.id) existingInShopify.add(node.id);
      }
    } catch (err) {
      console.error(`[discount-reconcile] Failed verifying nodes for ${shop}:`, err);
      verificationSucceeded = false;
      break;
    }
  }

  let verifiedCount = existingInShopify.size;
  let recreatedCount = 0;
  let unlinkedCount = 0;
  let deletedCount = 0;
  let mutated = false;

  if (verificationSucceeded) {
    for (const c of campaigns) {
      // Skip catalog_price campaigns (they intentionally have no Shopify Discount node)
      if (c.shopifyDiscountKind === "catalog_price") continue;
      if (c.shopifyDiscountId && existingInShopify.has(c.shopifyDiscountId)) {
        continue;
      }

      const appFn = isAppFunctionCampaign(c);
      const isStillActiveOrScheduled = c.endsAt > now;

      if (appFn) {
        // App Function discount is either unlinked (after uninstall) or its stored GID vanished
        if (c.shopifyDiscountId) {
          await prisma.campaign.update({
            where: { id: c.id },
            data: { shopifyDiscountId: null },
          });
          unlinkedCount += 1;
          mutated = true;
        }

        if (isStillActiveOrScheduled && canCreateDiscounts) {
          const syncRes = await syncCampaignToShopifyDiscount(
            { ...c, shopifyDiscountId: null },
            admin,
          );
          if (syncRes.shopifyDiscountId) {
            recreatedCount += 1;
            verifiedCount += 1;
            mutated = true;
          }
        } else if (!isStillActiveOrScheduled && c.status !== "ended") {
          await prisma.campaign.update({
            where: { id: c.id },
            data: { shopifyDiscountId: null, status: "ended" },
          });
          mutated = true;
        }
      } else if (c.shopifyDiscountId) {
        // Native Shopify discount whose stored GID no longer exists in Shopify Admin
        // (deleted directly in Shopify Admin while uninstalled or during a missed webhook).
        const attrCount = await prisma.orderAttribution.count({
          where: { campaignId: c.id },
        });
        if (attrCount === 0) {
          await prisma.campaign.delete({ where: { id: c.id } });
          deletedCount += 1;
        } else {
          await prisma.campaign.update({
            where: { id: c.id },
            data: { shopifyDiscountId: null, status: "ended" },
          });
          unlinkedCount += 1;
        }
        mutated = true;
      }
    }
  }

  // 2. Import any native Shopify discounts created outside OtterWP
  const imported = await importMissingShopifyDiscounts(shop, admin).catch(
    () => ({ importedCount: 0 }),
  );

  // 3. Refresh storefront metafields & Sidekick summary if anything changed
  if (mutated && imported.importedCount === 0) {
    await syncShopMetafieldsAndDiscountFunction(shop, admin).catch(() => {});
  }

  return {
    verifiedCount,
    recreatedCount,
    unlinkedCount,
    deletedCount,
    importedCount: imported.importedCount,
  };
}
