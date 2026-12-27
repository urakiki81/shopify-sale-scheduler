import prisma from "../db.server";

export interface ShopifyOrderWebhookPayload {
  id: number | string;
  admin_graphql_api_id?: string;
  name?: string;
  created_at?: string;
  currency?: string;
  subtotal_price?: string;
  total_price?: string;
  total_discounts?: string;
  cancelled_at?: string | null;
  discount_applications?: Array<{
    type?: string;
    code?: string;
    title?: string;
    value?: string;
    value_type?: string;
    target_type?: string;
  }>;
  discount_codes?: Array<{
    code?: string;
    amount?: string;
    type?: string;
  }>;
  line_items?: Array<{
    product_id?: number | string | null;
    variant_id?: number | string | null;
    title?: string;
    quantity?: number;
    price?: string;
    total_discount?: string;
  }>;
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

/**
 * Attributes an incoming Shopify order (from orders/paid or orders/create webhook)
 * to all matching active campaigns for analytics and AI sale history tracking.
 */
export async function recordOrderAttribution(
  shop: string,
  payload: ShopifyOrderWebhookPayload,
): Promise<number> {
  const orderId =
    payload.admin_graphql_api_id || `gid://shopify/Order/${payload.id}`;
  const orderCreatedAt = payload.created_at
    ? new Date(payload.created_at)
    : new Date();
  const cancelled = Boolean(payload.cancelled_at);

  const activeCampaigns = await prisma.campaign.findMany({
    where: {
      shop,
      startsAt: { lte: orderCreatedAt },
      endsAt: { gte: orderCreatedAt },
      status: { not: "paused" },
    },
    include: { items: true },
  });

  if (activeCampaigns.length === 0) return 0;

  const lineItems = payload.line_items ?? [];
  const orderSubtotal = parseFloat(payload.subtotal_price || payload.total_price || "0");
  const totalDiscounts = parseFloat(payload.total_discounts || "0");
  const currencyCode = payload.currency || "USD";
  let attributedCount = 0;

  // Collect all discount codes actually applied to this order (case-insensitive)
  const appliedCodes = new Set<string>();
  for (const dc of payload.discount_codes ?? []) {
    if (dc?.code) appliedCodes.add(dc.code.trim().toLowerCase());
  }
  for (const da of payload.discount_applications ?? []) {
    if (da?.code) appliedCodes.add(da.code.trim().toLowerCase());
  }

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
    const codeWasApplied = Boolean(expectedCode && appliedCodes.has(expectedCode));

    // If this is a Discount Code campaign, only attribute orders where that exact code was used
    if (isCodeCampaign && expectedCode && !codeWasApplied) {
      continue;
    }

    let qualified = false;
    let revenue = 0;
    let discountTotal = 0;
    let itemsCount = 0;
    const matchedProducts: Array<{
      productId: string;
      variantId: string;
      title: string;
      quantity: number;
      revenue: number;
    }> = [];

    if (
      campaign.discountType === "simple" ||
      campaign.discountType === "ai_create_sale"
    ) {
      const variantMap = new Map(
        campaign.items.map((i) => [i.variantId, i]),
      );
      for (const li of lineItems) {
        const vGid = toVariantGid(li.variant_id);
        const match = variantMap.get(vGid);
        if (match) {
          qualified = true;
          const qty = li.quantity ?? 1;
          const lineRev = parseFloat(li.price || "0") * qty;
          const lineSavings = Math.max(0, match.regularPrice - match.salePrice) * qty;
          revenue += lineRev;
          discountTotal += lineSavings;
          itemsCount += qty;
          matchedProducts.push({
            productId: toProductGid(li.product_id),
            variantId: vGid,
            title: li.title || match.productTitle,
            quantity: qty,
            revenue: lineRev,
          });
        }
      }
    } else {
      if (
        campaign.discountType === "total_spend" ||
        campaign.discountType === "free_shipping" ||
        campaign.discountType === "free_products"
      ) {
        const threshold = Number(config.threshold ?? 0);
        if (codeWasApplied || orderSubtotal >= threshold) {
          qualified = true;
          revenue = orderSubtotal;
          discountTotal = totalDiscounts;
          for (const li of lineItems) {
            const qty = li.quantity ?? 1;
            itemsCount += qty;
            matchedProducts.push({
              productId: toProductGid(li.product_id),
              variantId: toVariantGid(li.variant_id),
              title: li.title || "Item",
              quantity: qty,
              revenue: parseFloat(li.price || "0") * qty,
            });
          }
        }
      } else {
        // BOGO, Bulk, Bundle — match when the exact discount code was used OR an automatic discount application matches
        const appMatched =
          codeWasApplied ||
          (payload.discount_applications ?? []).some((d) =>
            (d.title || "").toLowerCase().includes(campaign.name.toLowerCase()) ||
            (d.title || "").toLowerCase().includes("otterwp") ||
            (d.title || "").toLowerCase().includes("sale scheduler"),
          );
        if (appMatched && (codeWasApplied || totalDiscounts > 0)) {
          qualified = true;
          revenue = orderSubtotal;
          discountTotal = totalDiscounts;
          for (const li of lineItems) {
            const qty = li.quantity ?? 1;
            itemsCount += qty;
            matchedProducts.push({
              productId: toProductGid(li.product_id),
              variantId: toVariantGid(li.variant_id),
              title: li.title || "Item",
              quantity: qty,
              revenue: parseFloat(li.price || "0") * qty,
            });
          }
        }
      }
    }

    if (qualified) {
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
          revenue,
          discountTotal,
          itemsCount,
          currencyCode,
          productsJson: JSON.stringify(matchedProducts),
          cancelled,
          orderCreatedAt,
        },
        update: {
          revenue,
          discountTotal,
          itemsCount,
          productsJson: JSON.stringify(matchedProducts),
          cancelled,
        },
      });
      attributedCount += 1;
    }
  }

  return attributedCount;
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

  let totalRevenue = 0;
  let totalDiscount = 0;
  let totalItems = 0;
  const distinctOrders = new Set<string>();
  const productTotals = new Map<string, { title: string; units: number; revenue: number }>();
  const byCampaign = new Map<
    string,
    { orders: Set<string>; items: number; revenue: number; discount: number }
  >();

  for (const attr of attributions) {
    distinctOrders.add(attr.orderId);
    totalRevenue += attr.revenue;
    totalDiscount += attr.discountTotal;
    totalItems += attr.itemsCount;

    const dayKey = attr.orderCreatedAt.toISOString().slice(0, 10);
    const dayBucket = dailyMap.get(dayKey);
    if (dayBucket) {
      dayBucket.revenue += attr.revenue;
      dayBucket.discount += attr.discountTotal;
    }

    const cStats = byCampaign.get(attr.campaignId) ?? {
      orders: new Set<string>(),
      items: 0,
      revenue: 0,
      discount: 0,
    };
    cStats.orders.add(attr.orderId);
    cStats.items += attr.itemsCount;
    cStats.revenue += attr.revenue;
    cStats.discount += attr.discountTotal;
    byCampaign.set(attr.campaignId, cStats);

    try {
      const items = JSON.parse(attr.productsJson || "[]") as Array<{
        title?: string;
        quantity?: number;
        revenue?: number;
      }>;
      for (const item of items) {
        const title = item.title || "Product";
        const cur = productTotals.get(title) ?? { title, units: 0, revenue: 0 };
        cur.units += item.quantity ?? 1;
        cur.revenue += item.revenue ?? 0;
        productTotals.set(title, cur);
      }
    } catch {
      // ignore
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
      revenue: Math.round((st?.revenue ?? 0) * 100) / 100,
      discount: Math.round((st?.discount ?? 0) * 100) / 100,
    };
  });

  const topProducts = Array.from(productTotals.values())
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, 8)
    .map((p) => ({
      ...p,
      revenue: Math.round(p.revenue * 100) / 100,
    }));

  return {
    monthLabel: `Last ${days} Days`,
    currencyCode,
    totalRevenue: Math.round(totalRevenue * 100) / 100,
    totalDiscount: Math.round(totalDiscount * 100) / 100,
    totalOrders: distinctOrders.size,
    totalItems,
    activeCampaignsCount,
    scheduledCampaignsCount,
    dailySeries: Array.from(dailyMap.entries()).map(([date, v]) => ({
      date,
      label: v.label,
      revenue: Math.round(v.revenue * 100) / 100,
      discount: Math.round(v.discount * 100) / 100,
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
