import prisma from "../db.server";

export interface ShopifyDiscountAllocation {
  amount?: string;
  discount_application_index?: number;
}

export interface ShopifyOrderLineItem {
  id?: number | string;
  product_id?: number | string | null;
  variant_id?: number | string | null;
  title?: string;
  quantity?: number;
  current_quantity?: number;
  price?: string;
  total_discount?: string;
  discount_allocations?: ShopifyDiscountAllocation[];
}

export interface ShopifyShippingLine {
  id?: number | string;
  price?: string;
  discounted_price?: string;
  discount_allocations?: ShopifyDiscountAllocation[];
}

export interface ShopifyDiscountApplication {
  type?: string;
  code?: string;
  title?: string;
  value?: string;
  value_type?: string;
  target_type?: string;
}

export interface ShopifyOrderWebhookPayload {
  id: number | string;
  admin_graphql_api_id?: string;
  name?: string;
  created_at?: string;
  currency?: string;
  financial_status?: string;
  subtotal_price?: string;
  current_subtotal_price?: string;
  total_price?: string;
  current_total_price?: string;
  total_discounts?: string;
  cancelled_at?: string | null;
  discount_applications?: ShopifyDiscountApplication[];
  discount_codes?: Array<{
    code?: string;
    amount?: string;
    type?: string;
  }>;
  line_items?: ShopifyOrderLineItem[];
  shipping_lines?: ShopifyShippingLine[];
}

export interface AttributedProductEntry {
  v?: number;
  lineKey?: string;
  productId: string;
  variantId: string;
  title: string;
  quantity: number;
  revenue: number;
  orderSubtotal?: number;
}

function round2(n: number): number {
  return Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
}

function toProductGid(id: number | string | null | undefined): string {
  if (!id) return "";
  const str = String(id);
  return str.startsWith("gid://") ? str : `gid://shopify/Product/${str}`;
}

function toVariantGid(id: number | string | null | undefined): string {
  if (!id) return "";
  const str = String(id);
  return str.startsWith("gid://") ? str : `gid://shopify/ProductVariant/${str}`;
}

function getLineQuantity(li: ShopifyOrderLineItem): number {
  if (typeof li.current_quantity === "number") {
    return Math.max(0, li.current_quantity);
  }
  return Math.max(0, li.quantity ?? 0);
}

function getLineTotalDiscount(li: ShopifyOrderLineItem): number {
  if (Array.isArray(li.discount_allocations) && li.discount_allocations.length > 0) {
    return round2(
      li.discount_allocations.reduce(
        (sum, a) => sum + (parseFloat(a.amount || "0") || 0),
        0,
      ),
    );
  }
  return round2(parseFloat(li.total_discount || "0") || 0);
}

function getLineDiscountForApps(
  li: ShopifyOrderLineItem,
  appIndices: Set<number>,
): number {
  if (
    appIndices.size === 0 ||
    !Array.isArray(li.discount_allocations) ||
    li.discount_allocations.length === 0
  ) {
    return 0;
  }
  return round2(
    li.discount_allocations
      .filter(
        (a) =>
          typeof a.discount_application_index === "number" &&
          appIndices.has(a.discount_application_index),
      )
      .reduce((sum, a) => sum + (parseFloat(a.amount || "0") || 0), 0),
  );
}

function getLineNetRevenue(li: ShopifyOrderLineItem): number {
  const qty = getLineQuantity(li);
  const gross = (parseFloat(li.price || "0") || 0) * qty;
  return round2(Math.max(0, gross - getLineTotalDiscount(li)));
}

function getLineKey(li: ShopifyOrderLineItem, index: number): string {
  if (li.id !== undefined && li.id !== null && String(li.id) !== "") {
    return `line:${String(li.id)}`;
  }
  const vGid = toVariantGid(li.variant_id);
  if (vGid) return `var:${vGid}`;
  const pGid = toProductGid(li.product_id);
  if (pGid) return `prod:${pGid}:${index}`;
  return `idx:${index}:${li.title || "item"}`;
}

function getShippingDiscountForApps(
  shippingLines: ShopifyShippingLine[],
  appIndices: Set<number>,
): number {
  let total = 0;
  for (const sl of shippingLines) {
    if (
      Array.isArray(sl.discount_allocations) &&
      sl.discount_allocations.length > 0
    ) {
      for (const a of sl.discount_allocations) {
        if (
          typeof a.discount_application_index === "number" &&
          appIndices.has(a.discount_application_index)
        ) {
          total += parseFloat(a.amount || "0") || 0;
        }
      }
    } else if (appIndices.size > 0) {
      const orig = parseFloat(sl.price || "0") || 0;
      const disc = parseFloat(sl.discounted_price || sl.price || "0") || 0;
      total += Math.max(0, orig - disc);
    }
  }
  return round2(total);
}

/**
 * Matches a campaign against Shopify's order `discount_applications[]` without
 * false positives (no generic "otterwp" substring matching, and distinguishes
 * numbered titles like "Winter Sale" vs "Winter Sale (2)").
 */
export function findMatchingDiscountAppIndices(
  campaign: { name: string; discountType: string },
  config: Record<string, unknown>,
  discountApplications: ShopifyDiscountApplication[],
  allExactCampaignNames: Set<string>,
): Set<number> {
  const matched = new Set<number>();
  const isCodeCampaign = config.discountMethod === "code";
  const expectedCode =
    isCodeCampaign && typeof config.discountCode === "string"
      ? config.discountCode.trim().toLowerCase()
      : "";
  const isShippingCampaign = campaign.discountType === "free_shipping";
  const campaignNameLower = campaign.name.trim().toLowerCase();
  const noticeLower =
    typeof config.notice === "string" ? config.notice.trim().toLowerCase() : "";

  for (let idx = 0; idx < discountApplications.length; idx++) {
    const da = discountApplications[idx];
    if (!da) continue;

    // Respect target_type when present (shipping vs line_item)
    if (isShippingCampaign) {
      if (da.target_type && da.target_type !== "shipping_line") continue;
    } else {
      if (da.target_type === "shipping_line") continue;
    }

    const daCode = (da.code || "").trim().toLowerCase();
    const daTitle = (da.title || "").trim().toLowerCase();

    if (isCodeCampaign) {
      if (expectedCode && daCode === expectedCode) {
        matched.add(idx);
      }
      continue;
    }

    // Automatic campaigns never match discount_code applications
    if (da.type === "discount_code" || daCode) continue;
    if (!daTitle) continue;

    // 1. Exact title match with campaign name
    if (campaignNameLower && daTitle === campaignNameLower) {
      matched.add(idx);
      continue;
    }

    // 2. Exact match with custom function notice message
    if (noticeLower && daTitle === noticeLower) {
      matched.add(idx);
      continue;
    }

    // 3. Shopify Function candidate message pattern: "${campaign.name} (details...)"
    //    Exclude pure numeric suffixes like "(2)" and titles owned verbatim by another campaign.
    if (
      campaignNameLower &&
      !allExactCampaignNames.has(daTitle) &&
      daTitle.startsWith(`${campaignNameLower} (`) &&
      daTitle.endsWith(")")
    ) {
      const suffix = daTitle.slice(campaignNameLower.length + 1);
      if (!/^\(\d+\)$/.test(suffix)) {
        matched.add(idx);
      }
    }
  }

  return matched;
}

/**
 * Attributes an incoming Shopify order (from orders/paid or orders/create webhook)
 * strictly to the active campaigns that actually applied to the order, using
 * Shopify's exact net line-item revenue and discount_allocations.
 */
export async function recordOrderAttribution(
  shop: string,
  payload: ShopifyOrderWebhookPayload,
  options?: { includePaused?: boolean },
): Promise<number> {
  const orderId =
    payload.admin_graphql_api_id || `gid://shopify/Order/${payload.id}`;
  const orderCreatedAt = payload.created_at
    ? new Date(payload.created_at)
    : new Date();
  const financialStatus = String(payload.financial_status || "").toLowerCase();
  const cancelled =
    Boolean(payload.cancelled_at) ||
    financialStatus === "voided" ||
    financialStatus === "refunded";

  if (cancelled) {
    await prisma.orderAttribution.updateMany({
      where: { shop, orderId },
      data: { cancelled: true },
    });
    return 0;
  }

  const activeCampaigns = await prisma.campaign.findMany({
    where: {
      shop,
      startsAt: { lte: orderCreatedAt },
      endsAt: { gte: orderCreatedAt },
      ...(options?.includePaused ? {} : { status: { not: "paused" } }),
    },
    include: { items: true },
  });

  if (activeCampaigns.length === 0) {
    await prisma.orderAttribution.deleteMany({
      where: { shop, orderId },
    });
    return 0;
  }

  const lineItems = (payload.line_items ?? []).filter(
    (li) => getLineQuantity(li) > 0,
  );
  const shippingLines = payload.shipping_lines ?? [];
  const discountApplications = payload.discount_applications ?? [];
  const orderSubtotal = round2(
    parseFloat(
      payload.current_subtotal_price ||
        payload.subtotal_price ||
        payload.current_total_price ||
        payload.total_price ||
        "0",
    ) || 0,
  );
  const totalDiscounts = round2(parseFloat(payload.total_discounts || "0") || 0);
  const currencyCode = payload.currency || "USD";

  // Collect all discount codes actually applied to this order (case-insensitive)
  const appliedCodeAmounts = new Map<string, number>();
  for (const dc of payload.discount_codes ?? []) {
    if (dc?.code) {
      appliedCodeAmounts.set(
        dc.code.trim().toLowerCase(),
        round2(parseFloat(dc.amount || "0") || 0),
      );
    }
  }
  for (const da of discountApplications) {
    if (da?.code) {
      const k = da.code.trim().toLowerCase();
      if (!appliedCodeAmounts.has(k)) appliedCodeAmounts.set(k, 0);
    }
  }

  const allExactCampaignNames = new Set(
    activeCampaigns.map((c) => c.name.trim().toLowerCase()).filter(Boolean),
  );

  // Pre-build full-order net line items for order-level / BOGO / shipping campaigns
  const allOrderProducts: AttributedProductEntry[] = lineItems.map((li, idx) => ({
    v: 2,
    lineKey: getLineKey(li, idx),
    productId: toProductGid(li.product_id),
    variantId: toVariantGid(li.variant_id),
    title: li.title || "Item",
    quantity: getLineQuantity(li),
    revenue: getLineNetRevenue(li),
    orderSubtotal,
  }));
  const allOrderUnits = allOrderProducts.reduce((s, p) => s + p.quantity, 0);

  const qualifiedCampaignIds: string[] = [];

  for (const campaign of activeCampaigns) {
    let config: Record<string, unknown> = {};
    try {
      config = JSON.parse(campaign.configJson || "{}");
    } catch {
      config = {};
    }

    const isCodeCampaign = config.discountMethod === "code";
    const expectedCode =
      isCodeCampaign && typeof config.discountCode === "string"
        ? config.discountCode.trim().toLowerCase()
        : "";
    const codeWasApplied = Boolean(
      expectedCode && appliedCodeAmounts.has(expectedCode),
    );

    if (isCodeCampaign && (!expectedCode || !codeWasApplied)) {
      continue;
    }

    const matchedAppIndices = findMatchingDiscountAppIndices(
      campaign,
      config,
      discountApplications,
      allExactCampaignNames,
    );

    let qualified = false;
    let revenue = 0;
    let discountTotal = 0;
    let itemsCount = 0;
    let matchedProducts: AttributedProductEntry[] = [];

    const isSimple =
      campaign.discountType === "simple" ||
      campaign.discountType === "ai_create_sale";
    const isCatalogPriceMode =
      isSimple && String(config.deliveryMode || "native_discount") === "catalog_price";

    if (isCatalogPriceMode) {
      const variantMap = new Map(campaign.items.map((i) => [i.variantId, i]));
      for (let idx = 0; idx < lineItems.length; idx++) {
        const li = lineItems[idx];
        const vGid = toVariantGid(li.variant_id);
        const match = variantMap.get(vGid);
        if (!match) continue;
        const unitPrice = parseFloat(li.price || "0") || 0;
        const priceLooksDiscounted =
          campaign.priceApplied ||
          (match.salePrice < match.regularPrice &&
            unitPrice <= match.salePrice + 0.02);
        if (!priceLooksDiscounted) continue;

        const qty = getLineQuantity(li);
        const netRev = getLineNetRevenue(li);
        const lineSavings = round2(
          Math.max(0, match.regularPrice - unitPrice) * qty,
        );
        qualified = true;
        revenue = round2(revenue + netRev);
        discountTotal = round2(discountTotal + lineSavings);
        itemsCount += qty;
        matchedProducts.push({
          v: 2,
          lineKey: getLineKey(li, idx),
          productId: toProductGid(li.product_id),
          variantId: vGid,
          title: li.title || match.productTitle,
          quantity: qty,
          revenue: netRev,
          orderSubtotal,
        });
      }
    } else if (isSimple || campaign.discountType === "bulk_discount") {
      // Must actually match a Shopify discount application (or applied code) on this order
      if (matchedAppIndices.size > 0 || codeWasApplied) {
        const variantMap = new Map(campaign.items.map((i) => [i.variantId, i]));
        const hasAnyLineAllocations = lineItems.some(
          (li) =>
            Array.isArray(li.discount_allocations) &&
            li.discount_allocations.length > 0,
        );

        for (let idx = 0; idx < lineItems.length; idx++) {
          const li = lineItems[idx];
          const qty = getLineQuantity(li);
          const vGid = toVariantGid(li.variant_id);
          const allocDisc = getLineDiscountForApps(li, matchedAppIndices);

          const lineMatched = hasAnyLineAllocations
            ? allocDisc > 0
            : isSimple
              ? variantMap.has(vGid)
              : true;

          if (!lineMatched) continue;

          const netRev = getLineNetRevenue(li);
          qualified = true;
          revenue = round2(revenue + netRev);
          discountTotal = round2(discountTotal + allocDisc);
          itemsCount += qty;
          matchedProducts.push({
            v: 2,
            lineKey: getLineKey(li, idx),
            productId: toProductGid(li.product_id),
            variantId: vGid,
            title: li.title || variantMap.get(vGid)?.productTitle || "Item",
            quantity: qty,
            revenue: netRev,
            orderSubtotal,
          });
        }

        // Fallback for minimal payloads lacking line-level discount_allocations
        if (qualified && discountTotal === 0) {
          if (codeWasApplied && (appliedCodeAmounts.get(expectedCode) ?? 0) > 0) {
            discountTotal = appliedCodeAmounts.get(expectedCode) ?? 0;
          } else if (discountApplications.length === 1 && totalDiscounts > 0) {
            discountTotal = totalDiscounts;
          }
        }
      }
    } else if (campaign.discountType === "free_shipping") {
      if (matchedAppIndices.size > 0 || codeWasApplied) {
        const shipDisc = getShippingDiscountForApps(
          shippingLines,
          matchedAppIndices,
        );
        qualified = true;
        revenue = orderSubtotal;
        discountTotal =
          shipDisc > 0
            ? shipDisc
            : codeWasApplied
              ? (appliedCodeAmounts.get(expectedCode) ?? 0)
              : 0;
        itemsCount = allOrderUnits;
        matchedProducts = allOrderProducts;
      }
    } else {
      // Amount Off Order (total_spend), Buy X Get Y (buy_x_for_y_discount),
      // Free Gift with Spend (free_products), Bundle (bundle)
      if (matchedAppIndices.size > 0 || codeWasApplied) {
        const allocDiscTotal = round2(
          lineItems.reduce(
            (sum, li) => sum + getLineDiscountForApps(li, matchedAppIndices),
            0,
          ),
        );
        const fallbackDisc =
          codeWasApplied && (appliedCodeAmounts.get(expectedCode) ?? 0) > 0
            ? (appliedCodeAmounts.get(expectedCode) ?? 0)
            : discountApplications.length <= 1
              ? totalDiscounts
              : 0;
        const resolvedDiscount =
          allocDiscTotal > 0 ? allocDiscTotal : fallbackDisc;

        if (resolvedDiscount > 0 || codeWasApplied) {
          qualified = true;
          revenue = orderSubtotal;
          discountTotal = resolvedDiscount;
          itemsCount = allOrderUnits;
          matchedProducts = allOrderProducts;
        }
      }
    }

    if (qualified) {
      qualifiedCampaignIds.push(campaign.id);
      const dataPayload = {
        revenue: round2(revenue),
        discountTotal: round2(discountTotal),
        itemsCount,
        productsJson: JSON.stringify(matchedProducts),
        cancelled: false,
      };
      try {
        await prisma.orderAttribution.upsert({
          where: {
            shop_orderId_campaignId: {
              shop,
              orderId,
              campaignId: campaign.id,
            },
          },
          create: {
            shop,
            orderId,
            orderName: payload.name || String(payload.id),
            campaignId: campaign.id,
            currencyCode,
            orderCreatedAt,
            ...dataPayload,
          },
          update: dataPayload,
        });
      } catch (err) {
        // Handle rare concurrent orders/create + orders/paid upsert race
        await prisma.orderAttribution.updateMany({
          where: { shop, orderId, campaignId: campaign.id },
          data: dataPayload,
        });
        void err;
      }
    }
  }

  // Remove any stale attribution rows for this order that no longer qualify
  if (qualifiedCampaignIds.length > 0) {
    await prisma.orderAttribution.deleteMany({
      where: {
        shop,
        orderId,
        campaignId: { notIn: qualifiedCampaignIds },
      },
    });
  } else {
    await prisma.orderAttribution.deleteMany({
      where: { shop, orderId },
    });
  }

  return qualifiedCampaignIds.length;
}

export async function markOrderCancelled(shop: string, orderIdRaw: number | string) {
  const orderId = String(orderIdRaw).startsWith("gid://")
    ? String(orderIdRaw)
    : `gid://shopify/Order/${orderIdRaw}`;
  await prisma.orderAttribution.updateMany({
    where: { shop, orderId },
    data: { cancelled: true },
  });
}

export interface AnalyticsSummary {
  monthLabel: string;
  currencyCode: string;
  totalRevenue: number;
  totalDiscount: number;
  totalOrders: number;
  totalItems: number;
  activeCampaignsCount: number;
  scheduledCampaignsCount: number;
  dailySeries: Array<{ date: string; label: string; revenue: number; discount: number }>;
  topProducts: Array<{ title: string; units: number; revenue: number }>;
  campaignBreakdown: Array<{
    id: string;
    saleCode: string;
    name: string;
    discountType: string;
    status: string;
    orders: number;
    items: number;
    revenue: number;
    discount: number;
  }>;
}

function parseAttributedProducts(productsJson: string): AttributedProductEntry[] {
  try {
    const parsed = JSON.parse(productsJson || "[]");
    return Array.isArray(parsed) ? (parsed as AttributedProductEntry[]) : [];
  } catch {
    return [];
  }
}

export interface DeduplicatedOrderMetrics {
  orderId: string;
  orderCreatedAt: Date;
  revenue: number;
  discount: number;
  itemsCount: number;
  products: AttributedProductEntry[];
}

/**
 * Deduplicates OrderAttribution rows by orderId so store-wide revenue,
 * discounts, units, daily charts, and top products NEVER double/triple-count
 * an order when multiple campaigns apply to (or overlap on) the same order.
 */
export function aggregateDeduplicatedOrders(
  attributions: Array<{
    orderId: string;
    campaignId: string;
    revenue: number;
    discountTotal: number;
    itemsCount: number;
    productsJson: string;
    orderCreatedAt: Date;
  }>,
): DeduplicatedOrderMetrics[] {
  const byOrder = new Map<string, typeof attributions>();
  for (const attr of attributions) {
    const list = byOrder.get(attr.orderId) ?? [];
    list.push(attr);
    byOrder.set(attr.orderId, list);
  }

  const result: DeduplicatedOrderMetrics[] = [];

  for (const [orderId, rows] of byOrder.entries()) {
    const orderCreatedAt = rows[0].orderCreatedAt;

    if (rows.length === 1) {
      const only = rows[0];
      result.push({
        orderId,
        orderCreatedAt,
        revenue: round2(only.revenue),
        discount: round2(only.discountTotal),
        itemsCount: only.itemsCount,
        products: parseAttributedProducts(only.productsJson),
      });
      continue;
    }

    const rowProducts = rows.map((r) => parseAttributedProducts(r.productsJson));
    const isAllV2 = rowProducts.every(
      (list) => list.length > 0 && list.every((p) => p.v === 2),
    );

    const uniqueProducts = new Map<string, AttributedProductEntry>();
    let totalProductEntries = 0;
    let knownOrderSubtotal: number | undefined;

    for (const list of rowProducts) {
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        totalProductEntries += 1;
        if (
          typeof p.orderSubtotal === "number" &&
          Number.isFinite(p.orderSubtotal)
        ) {
          knownOrderSubtotal =
            knownOrderSubtotal === undefined
              ? p.orderSubtotal
              : Math.max(knownOrderSubtotal, p.orderSubtotal);
        }
        const key =
          p.lineKey ||
          (p.variantId ? `var:${p.variantId}` : "") ||
          (p.productId ? `prod:${p.productId}` : "") ||
          `title:${(p.title || "Product").toLowerCase()}`;
        const existing = uniqueProducts.get(key);
        if (!existing) {
          uniqueProducts.set(key, p);
        } else if (p.v === 2 && existing.v !== 2) {
          uniqueProducts.set(key, p);
        }
      }
    }

    const mergedProducts = Array.from(uniqueProducts.values());
    const hasOverlap =
      mergedProducts.length === 0 || mergedProducts.length < totalProductEntries;

    if (!hasOverlap) {
      // Disjoint line items across campaigns (e.g. Campaign A discounted Shirt, Campaign B discounted Hat)
      const summedRev = round2(rows.reduce((s, r) => s + r.revenue, 0));
      result.push({
        orderId,
        orderCreatedAt,
        revenue:
          knownOrderSubtotal !== undefined
            ? Math.min(summedRev, round2(knownOrderSubtotal))
            : summedRev,
        discount: round2(rows.reduce((s, r) => s + r.discountTotal, 0)),
        itemsCount: rows.reduce((s, r) => s + r.itemsCount, 0),
        products: mergedProducts,
      });
      continue;
    }

    // Overlapping campaigns on the same order (e.g. Product Sale + Free Shipping,
    // or legacy duplicate attribution rows): deduplicate items & revenue cleanly.
    const dedupItemsCount =
      mergedProducts.length > 0
        ? mergedProducts.reduce((s, p) => s + (p.quantity ?? 1), 0)
        : Math.max(...rows.map((r) => r.itemsCount));

    let dedupRevenue: number;
    if (isAllV2 && mergedProducts.length > 0) {
      const mergedRev = round2(
        mergedProducts.reduce((s, p) => s + (p.revenue ?? 0), 0),
      );
      dedupRevenue =
        knownOrderSubtotal !== undefined
          ? Math.min(mergedRev, round2(knownOrderSubtotal))
          : mergedRev;
    } else {
      // Legacy rows may have pre-discount line prices inside productsJson;
      // use the single-order row revenue directly without multiplying.
      dedupRevenue = round2(Math.max(...rows.map((r) => r.revenue)));
    }

    // In v2, each campaign records strictly its own discount_application allocation;
    // in legacy rows, multiple rows stored the full order total_discounts.
    const dedupDiscount = isAllV2
      ? round2(rows.reduce((s, r) => s + r.discountTotal, 0))
      : round2(Math.max(...rows.map((r) => r.discountTotal)));

    result.push({
      orderId,
      orderCreatedAt,
      revenue: dedupRevenue,
      discount: dedupDiscount,
      itemsCount: dedupItemsCount,
      products: mergedProducts,
    });
  }

  return result;
}

const RECONCILE_ORDERS_QUERY = `#graphql
  query ReconcileAttributedOrders($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Order {
        id
        name
        createdAt
        cancelledAt
        displayFinancialStatus
        currencyCode
        subtotalPriceSet { shopMoney { amount } }
        currentSubtotalPriceSet { shopMoney { amount } }
        totalPriceSet { shopMoney { amount } }
        currentTotalPriceSet { shopMoney { amount } }
        totalDiscountsSet { shopMoney { amount } }
        discountApplications(first: 20) {
          nodes {
            __typename
            targetType
            ... on AutomaticDiscountApplication { title }
            ... on DiscountCodeApplication { code }
            ... on ManualDiscountApplication { title }
            ... on ScriptDiscountApplication { title }
          }
        }
        lineItems(first: 100) {
          nodes {
            id
            title
            quantity
            currentQuantity
            originalUnitPriceSet { shopMoney { amount } }
            product { id }
            variant { id }
            discountAllocations {
              allocatedAmountSet { shopMoney { amount } }
              discountApplication {
                __typename
                targetType
                ... on AutomaticDiscountApplication { title }
                ... on DiscountCodeApplication { code }
                ... on ManualDiscountApplication { title }
                ... on ScriptDiscountApplication { title }
              }
            }
          }
        }
        shippingLines(first: 10) {
          nodes {
            id
            originalPriceSet { shopMoney { amount } }
            discountedPriceSet { shopMoney { amount } }
            discountAllocations {
              allocatedAmountSet { shopMoney { amount } }
              discountApplication {
                __typename
                targetType
                ... on AutomaticDiscountApplication { title }
                ... on DiscountCodeApplication { code }
                ... on ManualDiscountApplication { title }
                ... on ScriptDiscountApplication { title }
              }
            }
          }
        }
      }
    }
  }
`;

function mapGraphQLDiscountApp(da: {
  __typename?: string;
  targetType?: string;
  title?: string;
  code?: string;
}): ShopifyDiscountApplication {
  const type =
    da.__typename === "DiscountCodeApplication"
      ? "discount_code"
      : da.__typename === "AutomaticDiscountApplication"
        ? "automatic"
        : da.__typename === "ScriptDiscountApplication"
          ? "script"
          : "manual";
  const target_type =
    da.targetType === "SHIPPING_LINE" ? "shipping_line" : "line_item";
  return {
    type,
    code: da.code,
    title: da.title,
    target_type,
  };
}

function discountAppFingerprint(da: ShopifyDiscountApplication): string {
  return `${da.type || ""}|${da.target_type || ""}|${(da.code || "").toLowerCase()}|${(da.title || "").toLowerCase()}`;
}

/**
 * One-time self-healing reconciliation for any legacy (pre-v2) OrderAttribution
 * rows: fetches the authoritative Order nodes from Shopify Admin GraphQL and
 * re-runs `recordOrderAttribution` so both store-wide AND per-campaign stats
 * match Shopify Admin to the exact cent. Runs zero API calls once rows are v2.
 */
export async function reconcileLegacyOrderAttributions(
  shop: string,
  admin?: {
    graphql: (
      query: string,
      options?: { variables?: Record<string, unknown> },
    ) => Promise<Response>;
  },
): Promise<number> {
  if (!admin) return 0;

  const recentRows = await prisma.orderAttribution.findMany({
    where: { shop, cancelled: false },
    select: { orderId: true, productsJson: true },
    orderBy: { orderCreatedAt: "desc" },
    take: 100,
  });

  const legacyOrderIds = Array.from(
    new Set(
      recentRows
        .filter((row) => {
          const products = parseAttributedProducts(row.productsJson);
          return products.length === 0 || products.some((p) => p.v !== 2);
        })
        .map((row) => row.orderId),
    ),
  ).slice(0, 25);

  if (legacyOrderIds.length === 0) return 0;

  try {
    const res = await admin.graphql(RECONCILE_ORDERS_QUERY, {
      variables: { ids: legacyOrderIds },
    });
    const json = (await res.json()) as {
      data?: {
        nodes?: Array<{
          id?: string;
          name?: string;
          createdAt?: string;
          cancelledAt?: string | null;
          displayFinancialStatus?: string;
          currencyCode?: string;
          subtotalPriceSet?: { shopMoney?: { amount?: string } };
          currentSubtotalPriceSet?: { shopMoney?: { amount?: string } };
          totalPriceSet?: { shopMoney?: { amount?: string } };
          currentTotalPriceSet?: { shopMoney?: { amount?: string } };
          totalDiscountsSet?: { shopMoney?: { amount?: string } };
          discountApplications?: {
            nodes?: Array<{
              __typename?: string;
              targetType?: string;
              title?: string;
              code?: string;
            }>;
          };
          lineItems?: {
            nodes?: Array<{
              id?: string;
              title?: string;
              quantity?: number;
              currentQuantity?: number;
              originalUnitPriceSet?: { shopMoney?: { amount?: string } };
              product?: { id?: string } | null;
              variant?: { id?: string } | null;
              discountAllocations?: Array<{
                allocatedAmountSet?: { shopMoney?: { amount?: string } };
                discountApplication?: {
                  __typename?: string;
                  targetType?: string;
                  title?: string;
                  code?: string;
                };
              }>;
            }>;
          };
          shippingLines?: {
            nodes?: Array<{
              id?: string;
              originalPriceSet?: { shopMoney?: { amount?: string } };
              discountedPriceSet?: { shopMoney?: { amount?: string } };
              discountAllocations?: Array<{
                allocatedAmountSet?: { shopMoney?: { amount?: string } };
                discountApplication?: {
                  __typename?: string;
                  targetType?: string;
                  title?: string;
                  code?: string;
                };
              }>;
            }>;
          };
        } | null>;
      };
    };

    let reconciled = 0;
    for (const node of json.data?.nodes ?? []) {
      if (!node || !node.id) continue;
      const mappedApps = (node.discountApplications?.nodes ?? []).map(
        mapGraphQLDiscountApp,
      );
      const appIndexMap = new Map<string, number>();
      mappedApps.forEach((app, idx) => {
        const fp = discountAppFingerprint(app);
        if (!appIndexMap.has(fp)) appIndexMap.set(fp, idx);
      });

      const resolveAppIndex = (rawApp?: {
        __typename?: string;
        targetType?: string;
        title?: string;
        code?: string;
      }) => {
        if (!rawApp) return undefined;
        return appIndexMap.get(
          discountAppFingerprint(mapGraphQLDiscountApp(rawApp)),
        );
      };

      const webhookPayload: ShopifyOrderWebhookPayload = {
        id: node.id,
        admin_graphql_api_id: node.id,
        name: node.name,
        created_at: node.createdAt,
        cancelled_at: node.cancelledAt,
        financial_status: node.displayFinancialStatus,
        currency: node.currencyCode,
        subtotal_price: node.subtotalPriceSet?.shopMoney?.amount,
        current_subtotal_price: node.currentSubtotalPriceSet?.shopMoney?.amount,
        total_price: node.totalPriceSet?.shopMoney?.amount,
        current_total_price: node.currentTotalPriceSet?.shopMoney?.amount,
        total_discounts: node.totalDiscountsSet?.shopMoney?.amount,
        discount_applications: mappedApps,
        discount_codes: mappedApps
          .filter((a) => a.type === "discount_code" && a.code)
          .map((a) => ({ code: a.code })),
        line_items: (node.lineItems?.nodes ?? []).map((li) => ({
          id: li.id,
          title: li.title,
          quantity: li.quantity,
          current_quantity: li.currentQuantity,
          price: li.originalUnitPriceSet?.shopMoney?.amount,
          product_id: li.product?.id ?? null,
          variant_id: li.variant?.id ?? null,
          discount_allocations: (li.discountAllocations ?? []).map((alloc) => ({
            amount: alloc.allocatedAmountSet?.shopMoney?.amount,
            discount_application_index: resolveAppIndex(
              alloc.discountApplication,
            ),
          })),
        })),
        shipping_lines: (node.shippingLines?.nodes ?? []).map((sl) => ({
          id: sl.id,
          price: sl.originalPriceSet?.shopMoney?.amount,
          discounted_price: sl.discountedPriceSet?.shopMoney?.amount,
          discount_allocations: (sl.discountAllocations ?? []).map((alloc) => ({
            amount: alloc.allocatedAmountSet?.shopMoney?.amount,
            discount_application_index: resolveAppIndex(
              alloc.discountApplication,
            ),
          })),
        })),
      };

      await recordOrderAttribution(shop, webhookPayload, {
        includePaused: true,
      });
      reconciled += 1;
    }

    return reconciled;
  } catch (err) {
    console.warn(`[analytics] Legacy order reconciliation skipped for ${shop}:`, err);
    return 0;
  }
}

export async function getMonthlyAnalytics(
  shop: string,
  days = 30,
): Promise<AnalyticsSummary> {
  const now = new Date();
  const startWindow = new Date(now.getTime() - (days - 1) * 24 * 3600_000);
  startWindow.setUTCHours(0, 0, 0, 0);

  const [settings, campaigns, attributions] = await Promise.all([
    prisma.shopSettings.findUnique({ where: { shop } }),
    prisma.campaign.findMany({ where: { shop }, orderBy: { startsAt: "desc" } }),
    prisma.orderAttribution.findMany({
      where: {
        shop,
        cancelled: false,
        orderCreatedAt: { gte: startWindow },
      },
    }),
  ]);

  const currencyCode = settings?.currencyCode || "USD";

  // Prepare daily buckets
  const dailyMap = new Map<string, { label: string; revenue: number; discount: number }>();
  for (let i = 0; i < days; i++) {
    const d = new Date(startWindow.getTime() + i * 24 * 3600_000);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      timeZone: "UTC",
    });
    dailyMap.set(key, { label, revenue: 0, discount: 0 });
  }

  // Per-campaign stats (each campaign has at most 1 row per orderId)
  const byCampaign = new Map<
    string,
    { orders: Set<string>; items: number; revenue: number; discount: number }
  >();
  for (const attr of attributions) {
    const cStats = byCampaign.get(attr.campaignId) ?? {
      orders: new Set<string>(),
      items: 0,
      revenue: 0,
      discount: 0,
    };
    cStats.orders.add(attr.orderId);
    cStats.items += attr.itemsCount;
    cStats.revenue = round2(cStats.revenue + attr.revenue);
    cStats.discount = round2(cStats.discount + attr.discountTotal);
    byCampaign.set(attr.campaignId, cStats);
  }

  // Store-wide totals, daily chart, and top products deduplicated strictly per orderId
  const deduplicatedOrders = aggregateDeduplicatedOrders(attributions);

  let totalRevenue = 0;
  let totalDiscount = 0;
  let totalItems = 0;
  const productTotals = new Map<string, { title: string; units: number; revenue: number }>();

  for (const ord of deduplicatedOrders) {
    totalRevenue = round2(totalRevenue + ord.revenue);
    totalDiscount = round2(totalDiscount + ord.discount);
    totalItems += ord.itemsCount;

    const dayKey = ord.orderCreatedAt.toISOString().slice(0, 10);
    const dayBucket = dailyMap.get(dayKey);
    if (dayBucket) {
      dayBucket.revenue = round2(dayBucket.revenue + ord.revenue);
      dayBucket.discount = round2(dayBucket.discount + ord.discount);
    }

    for (const item of ord.products) {
      const title = item.title || "Product";
      const cur = productTotals.get(title) ?? { title, units: 0, revenue: 0 };
      cur.units += item.quantity ?? 1;
      cur.revenue = round2(cur.revenue + (item.revenue ?? 0));
      productTotals.set(title, cur);
    }
  }

  const activeCampaignsCount = campaigns.filter(
    (c) => c.status !== "paused" && now >= c.startsAt && now <= c.endsAt,
  ).length;
  const scheduledCampaignsCount = campaigns.filter(
    (c) => c.status !== "paused" && now < c.startsAt,
  ).length;

  const campaignBreakdown = campaigns.map((c) => {
    const st = byCampaign.get(c.id);
    return {
      id: c.id,
      saleCode: c.saleCode,
      name: c.name,
      discountType: c.discountType,
      status: c.status,
      orders: st ? st.orders.size : 0,
      items: st ? st.items : 0,
      revenue: round2(st?.revenue ?? 0),
      discount: round2(st?.discount ?? 0),
    };
  });

  const topProducts = Array.from(productTotals.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 8)
    .map((p) => ({
      ...p,
      revenue: round2(p.revenue),
    }));

  return {
    monthLabel: `Last ${days} Days`,
    currencyCode,
    totalRevenue: round2(totalRevenue),
    totalDiscount: round2(totalDiscount),
    totalOrders: deduplicatedOrders.length,
    totalItems,
    activeCampaignsCount,
    scheduledCampaignsCount,
    dailySeries: Array.from(dailyMap.entries()).map(([date, v]) => ({
      date,
      label: v.label,
      revenue: round2(v.revenue),
      discount: round2(v.discount),
    })),
    topProducts,
    campaignBreakdown,
  };
}

/**
 * Generates a CSV export for a single campaign or all campaigns (mirrors WooCommerce's CSV export).
 */
export async function exportCampaignsCsv(
  shop: string,
  campaignId?: string,
): Promise<string> {
  const escapeCsv = (val: unknown) => {
    const str = String(val ?? "");
    return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
  };
  const row = (cols: unknown[]) => cols.map(escapeCsv).join(",");

  // Detailed type-specific CSV export for a single campaign (mirrors WooCommerce plugin CSV export)
  if (campaignId) {
    const campaign = await prisma.campaign.findFirst({
      where: { shop, id: campaignId },
      include: { items: true },
    });
    if (!campaign) return "\uFEFFCampaign Not Found\n";

    let cfg: Record<string, unknown> = {};
    try {
      cfg = JSON.parse(campaign.configJson || "{}");
    } catch {
      cfg = {};
    }

    const start = campaign.startsAt.toISOString();
    const end = campaign.endsAt.toISOString();
    const method = cfg.discountMethod === "code" ? "Discount Code" : "Automatic";
    const code =
      cfg.discountMethod === "code" ? String(cfg.discountCode || "") : "";
    const out: string[] = [];

    if (
      campaign.discountType === "simple" ||
      campaign.discountType === "ai_create_sale"
    ) {
      const colTitles =
        (cfg.collectionTitles as Record<string, string> | undefined) ?? {};
      out.push(
        row([
          "Campaign Name",
          "Discount Type",
          "Method",
          "Discount Code",
          "Sale Start Date",
          "Sale End Date",
          "Product ID",
          "Variant ID",
          "SKU",
          "Product Name",
          "Variant",
          "Collection",
          "Regular Price",
          "Sale Price",
          "Discount Amount",
          "Discount %",
          "Image URL",
        ]),
      );
      for (const item of campaign.items) {
        const diff = Math.max(0, item.regularPrice - item.salePrice);
        const pct =
          item.regularPrice > 0 && diff > 0
            ? `${Math.round((diff / item.regularPrice) * 1000) / 10}%`
            : "0%";
        out.push(
          row([
            campaign.name,
            "Amount Off Products",
            method,
            code,
            start,
            end,
            item.productId,
            item.variantId,
            item.sku,
            item.productTitle,
            item.variantTitle,
            item.collectionId
              ? colTitles[item.collectionId] || item.collectionId
              : "",
            item.regularPrice.toFixed(2),
            item.salePrice.toFixed(2),
            diff.toFixed(2),
            pct,
            item.imageUrl,
          ]),
        );
      }
      return `\uFEFF${out.join("\n")}`;
    }

    if (campaign.discountType === "buy_x_for_y_discount") {
      const effectType = String(cfg.discountEffectType || "free");
      const pct = Number(cfg.discountPercentage ?? 100);
      const rewardLabel =
        effectType === "free" || pct >= 100
          ? "100% OFF (FREE)"
          : effectType === "amount"
            ? `$${Number(cfg.discountAmountOff ?? 0).toFixed(2)} OFF each`
            : `${pct}% OFF`;
      out.push(
        row([
          "Campaign Name",
          "Discount Type",
          "Method",
          "Discount Code",
          "Sale Start Date",
          "Sale End Date",
          "Role",
          "Item Type",
          "Item ID",
          "Item Title",
          "Quantity / Threshold",
          "Reward Discount",
          "Max Uses Per Order",
        ]),
      );
      const buyItems = Array.isArray(cfg.buyItems)
        ? (cfg.buyItems as Array<{
            type?: string;
            id?: string;
            title?: string;
            qty?: number;
          }>)
        : [];
      const getItems = Array.isArray(cfg.getItems)
        ? (cfg.getItems as Array<{
            type?: string;
            id?: string;
            title?: string;
            qty?: number;
          }>)
        : [];
      for (const b of buyItems) {
        out.push(
          row([
            campaign.name,
            "Buy X Get Y",
            method,
            code,
            start,
            end,
            "Buy Trigger",
            b.type || "product",
            b.id || "",
            b.title || "",
            cfg.buyConditionType === "amount"
              ? `Min Spend ${cfg.buyAmount ?? 0}`
              : String(cfg.buyQuantity ?? b.qty ?? 1),
            rewardLabel,
            cfg.usesPerOrderLimit ?? "Unlimited",
          ]),
        );
      }
      for (const g of getItems) {
        out.push(
          row([
            campaign.name,
            "Buy X Get Y",
            method,
            code,
            start,
            end,
            "Get Reward",
            g.type || "product",
            g.id || "",
            g.title || "",
            String(cfg.getQuantity ?? g.qty ?? 1),
            rewardLabel,
            cfg.usesPerOrderLimit ?? "Unlimited",
          ]),
        );
      }
      return `\uFEFF${out.join("\n")}`;
    }

    if (campaign.discountType === "bulk_discount") {
      out.push(
        row([
          "Campaign Name",
          "Discount Type",
          "Method",
          "Discount Code",
          "Sale Start Date",
          "Sale End Date",
          "Target Type",
          "Target Title",
          "Min Quantity",
          "Discount %",
          "Applies To",
        ]),
      );
      const targets =
        Array.isArray(cfg.targets) && cfg.targets.length > 0
          ? (cfg.targets as Array<{ type?: string; title?: string }>)
          : [{ type: "storewide", title: "All Products" }];
      const tiers = Array.isArray(cfg.tiers)
        ? (cfg.tiers as Array<{ minQty: number; discount: number }>)
        : [];
      for (const t of targets) {
        for (const tier of tiers) {
          out.push(
            row([
              campaign.name,
              "Bulk / Tiered Discount",
              method,
              code,
              start,
              end,
              t.type || "product",
              t.title || "",
              tier.minQty,
              `${tier.discount}%`,
              cfg.appliesTo || "qualifying",
            ]),
          );
        }
      }
      return `\uFEFF${out.join("\n")}`;
    }

    if (campaign.discountType === "total_spend") {
      const amtType = cfg.amountType === "fixed" ? "Fixed Amount" : "Percentage";
      const minType = String(cfg.minRequirementType || "subtotal");
      out.push(
        row([
          "Campaign Name",
          "Discount Type",
          "Method",
          "Discount Code",
          "Sale Start Date",
          "Sale End Date",
          "Value Type",
          "Discount Value",
          "Min Requirement",
          "Min Threshold / Qty",
        ]),
      );
      out.push(
        row([
          campaign.name,
          "Amount Off Order",
          method,
          code,
          start,
          end,
          amtType,
          cfg.discountAmount ?? 0,
          minType,
          minType === "quantity"
            ? cfg.minQuantity ?? 0
            : minType === "subtotal"
              ? cfg.threshold ?? 0
              : "None",
        ]),
      );
      return `\uFEFF${out.join("\n")}`;
    }

    if (campaign.discountType === "free_shipping") {
      const minType = String(cfg.minRequirementType || "subtotal");
      const countries =
        cfg.destinationType === "countries" && Array.isArray(cfg.countryCodes)
          ? (cfg.countryCodes as string[]).join(" ")
          : "All Countries";
      out.push(
        row([
          "Campaign Name",
          "Discount Type",
          "Method",
          "Discount Code",
          "Sale Start Date",
          "Sale End Date",
          "Destination Countries",
          "Max Shipping Rate",
          "Min Requirement",
          "Min Threshold / Qty",
        ]),
      );
      out.push(
        row([
          campaign.name,
          "Free Shipping",
          method,
          code,
          start,
          end,
          countries,
          cfg.hasMaxShippingPrice ? cfg.maximumShippingPrice ?? "" : "No Cap",
          minType,
          minType === "quantity"
            ? cfg.minQuantity ?? 0
            : minType === "subtotal"
              ? cfg.threshold ?? 0
              : "None",
        ]),
      );
      return `\uFEFF${out.join("\n")}`;
    }

    // Free Gift or Bundle
    out.push(
      row([
        "Campaign Name",
        "Discount Type",
        "Method",
        "Discount Code",
        "Sale Start Date",
        "Sale End Date",
        "Threshold / Pricing",
        "Gift / Items",
      ]),
    );
    out.push(
      row([
        campaign.name,
        campaign.discountType === "free_products" ? "Free Gift" : "Bundle",
        method,
        code,
        start,
        end,
        cfg.threshold ?? cfg.discountValue ?? "",
        cfg.giftTitle ?? JSON.stringify(cfg.items ?? []),
      ]),
    );
    return `\uFEFF${out.join("\n")}`;
  }

  // Multi-campaign summary CSV export
  const campaigns = await prisma.campaign.findMany({
    where: { shop },
    include: { items: true, attributions: { where: { cancelled: false } } },
    orderBy: { startsAt: "desc" },
  });

  const rows: string[] = [
    row([
      "Sale Code",
      "Campaign Name",
      "Discount Type",
      "Status",
      "Start (UTC)",
      "End (UTC)",
      "Products Count",
      "Orders",
      "Units Sold",
      "Revenue",
      "Total Discount",
    ]),
  ];

  for (const c of campaigns) {
    const orders = new Set(c.attributions.map((a) => a.orderId)).size;
    const units = c.attributions.reduce((sum, a) => sum + a.itemsCount, 0);
    const revenue = c.attributions.reduce((sum, a) => sum + a.revenue, 0);
    const discount = c.attributions.reduce((sum, a) => sum + a.discountTotal, 0);

    rows.push(
      row([
        c.saleCode,
        c.name,
        c.discountType,
        c.status,
        c.startsAt.toISOString(),
        c.endsAt.toISOString(),
        c.items.length,
        orders,
        units,
        revenue.toFixed(2),
        discount.toFixed(2),
      ]),
    );
  }

  return `\uFEFF${rows.join("\n")}`;
}

const DISCOUNT_ANALYTICS_NODE_QUERY = `#graphql
  query DiscountNodeAnalytics($id: ID!) {
    discountNode(id: $id) {
      id
      discount {
        __typename
        ... on DiscountAutomaticBasic { asyncUsageCount status }
        ... on DiscountAutomaticBxgy { asyncUsageCount status }
        ... on DiscountAutomaticFreeShipping { asyncUsageCount status }
        ... on DiscountAutomaticApp { asyncUsageCount status }
        ... on DiscountCodeBasic {
          asyncUsageCount
          status
          totalSales { amount currencyCode }
        }
        ... on DiscountCodeBxgy {
          asyncUsageCount
          status
          totalSales { amount currencyCode }
        }
        ... on DiscountCodeFreeShipping {
          asyncUsageCount
          status
          totalSales { amount currencyCode }
        }
        ... on DiscountCodeApp {
          asyncUsageCount
          status
          totalSales { amount currencyCode }
        }
      }
    }
  }
`;

export interface CampaignAnalyticsDetail {
  campaignId: string;
  saleCode: string;
  name: string;
  discountType: string;
  status: string;
  startsAt: string;
  endsAt: string;
  currencyCode: string;
  totalRevenue: number;
  totalDiscount: number;
  totalOrders: number;
  totalItems: number;
  averageOrderValue: number;
  shopifyUsageCount: number | null;
  shopifyTotalSales: number | null;
  shopifyDiscountStatus: string | null;
  dailySeries: Array<{
    date: string;
    label: string;
    revenue: number;
    discount: number;
  }>;
  topProducts: Array<{ title: string; units: number; revenue: number }>;
  recentOrders: Array<{
    orderName: string;
    orderCreatedAt: string;
    itemsCount: number;
    revenue: number;
    discountTotal: number;
  }>;
}

/**
 * Computes detailed per-campaign analytics (local OrderAttribution records +
 * live Shopify native discount usage count & totalSales when linked).
 */
export async function getCampaignAnalytics(
  shop: string,
  campaignId: string,
  admin?: {
    graphql: (
      query: string,
      options?: { variables?: Record<string, unknown> },
    ) => Promise<Response>;
  },
): Promise<CampaignAnalyticsDetail | null> {
  await reconcileLegacyOrderAttributions(shop, admin);

  const [settings, campaign, attributions] = await Promise.all([
    prisma.shopSettings.findUnique({ where: { shop } }),
    prisma.campaign.findFirst({ where: { id: campaignId, shop } }),
    prisma.orderAttribution.findMany({
      where: { shop, campaignId, cancelled: false },
      orderBy: { orderCreatedAt: "desc" },
    }),
  ]);

  if (!campaign) return null;

  const currencyCode = settings?.currencyCode || "USD";

  // Query live Shopify native discount stats (redemption count + totalSales on code discounts)
  let shopifyUsageCount: number | null = null;
  let shopifyTotalSales: number | null = null;
  let shopifyDiscountStatus: string | null = null;

  if (campaign.shopifyDiscountId && admin) {
    try {
      const res = await admin.graphql(DISCOUNT_ANALYTICS_NODE_QUERY, {
        variables: { id: campaign.shopifyDiscountId },
      });
      const json = (await res.json()) as {
        data?: {
          discountNode?: {
            discount?: {
              asyncUsageCount?: number;
              status?: string;
              totalSales?: { amount?: string } | null;
            };
          };
        };
      };
      const node = json.data?.discountNode?.discount;
      if (node) {
        if (typeof node.asyncUsageCount === "number") {
          shopifyUsageCount = node.asyncUsageCount;
        }
        if (node.status) {
          shopifyDiscountStatus = node.status;
        }
        if (node.totalSales?.amount !== undefined) {
          const parsedSales = parseFloat(node.totalSales.amount);
          if (Number.isFinite(parsedSales)) shopifyTotalSales = parsedSales;
        }
      }
    } catch {
      // Non-fatal if discount node was deleted or unavailable
    }
  }

  // Build daily buckets across campaign duration (capped at 31 days for crisp chart readability)
  const startDay = new Date(campaign.startsAt);
  startDay.setUTCHours(0, 0, 0, 0);
  const endDay = new Date(campaign.endsAt);
  endDay.setUTCHours(0, 0, 0, 0);
  const spanDays = Math.min(
    31,
    Math.max(
      1,
      Math.ceil((endDay.getTime() - startDay.getTime()) / (24 * 3600_000)) + 1,
    ),
  );

  const dailyMap = new Map<
    string,
    { label: string; revenue: number; discount: number }
  >();
  for (let i = 0; i < spanDays; i++) {
    const d = new Date(startDay.getTime() + i * 24 * 3600_000);
    const key = d.toISOString().slice(0, 10);
    const label = d.toLocaleDateString("en-US", {
      month: "short",
      day: "2-digit",
      timeZone: "UTC",
    });
    dailyMap.set(key, { label, revenue: 0, discount: 0 });
  }

  let totalRevenue = 0;
  let totalDiscount = 0;
  let totalItems = 0;
  const distinctOrders = new Set<string>();
  const productTotals = new Map<
    string,
    { title: string; units: number; revenue: number }
  >();

  for (const attr of attributions) {
    distinctOrders.add(attr.orderId);
    totalRevenue += attr.revenue;
    totalDiscount += attr.discountTotal;
    totalItems += attr.itemsCount;

    const dayKey = attr.orderCreatedAt.toISOString().slice(0, 10);
    const bucket = dailyMap.get(dayKey);
    if (bucket) {
      bucket.revenue += attr.revenue;
      bucket.discount += attr.discountTotal;
    }

    try {
      const products = JSON.parse(attr.productsJson || "[]") as Array<{
        title?: string;
        quantity?: number;
        revenue?: number;
      }>;
      for (const p of products) {
        const title = p.title || "Product";
        const prev = productTotals.get(title) ?? { title, units: 0, revenue: 0 };
        prev.units += p.quantity ?? 1;
        prev.revenue += p.revenue ?? 0;
        productTotals.set(title, prev);
      }
    } catch {
      // ignore invalid JSON
    }
  }

  const effectiveRevenue =
    totalRevenue > 0
      ? totalRevenue
      : shopifyTotalSales !== null
        ? shopifyTotalSales
        : 0;
  const effectiveOrders =
    distinctOrders.size > 0
      ? distinctOrders.size
      : shopifyUsageCount !== null
        ? shopifyUsageCount
        : 0;
  const averageOrderValue =
    effectiveOrders > 0
      ? Math.round((effectiveRevenue / effectiveOrders) * 100) / 100
      : 0;

  return {
    campaignId: campaign.id,
    saleCode: campaign.saleCode,
    name: campaign.name,
    discountType: campaign.discountType,
    status: campaign.status,
    startsAt: campaign.startsAt.toISOString(),
    endsAt: campaign.endsAt.toISOString(),
    currencyCode,
    totalRevenue: Math.round(effectiveRevenue * 100) / 100,
    totalDiscount: Math.round(totalDiscount * 100) / 100,
    totalOrders: effectiveOrders,
    totalItems,
    averageOrderValue,
    shopifyUsageCount,
    shopifyTotalSales,
    shopifyDiscountStatus,
    dailySeries: Array.from(dailyMap.entries()).map(([date, v]) => ({
      date,
      label: v.label,
      revenue: Math.round(v.revenue * 100) / 100,
      discount: Math.round(v.discount * 100) / 100,
    })),
    topProducts: Array.from(productTotals.values())
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 8),
    recentOrders: attributions.slice(0, 15).map((a) => ({
      orderName: a.orderName || a.orderId.split("/").pop() || "Order",
      orderCreatedAt: a.orderCreatedAt.toISOString(),
      itemsCount: a.itemsCount,
      revenue: Math.round(a.revenue * 100) / 100,
      discountTotal: Math.round(a.discountTotal * 100) / 100,
    })),
  };
}
