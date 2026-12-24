/**
 * Headless Shopify Sidekick Data Extension (`admin.app.tools.data`)
 * Reads directly from Shopify's native Admin GraphQL API (`shopify:admin/api/graphql.json`)
 * so it has zero CORS or tunnel dependencies and works reliably in both dev and production.
 */
const SIDEKICK_DATA_QUERY = `
  query SidekickSaleSchedulerData {
    shop {
      name
      currencyCode
      ianaTimezone
      metafield(namespace: "$app:sale_scheduler", key: "sidekick_summary") {
        value
      }
    }
    discountNodes(first: 40, reverse: true) {
      nodes {
        id
        discount {
          __typename
          ... on DiscountAutomaticBasic {
            title
            summary
            status
            startsAt
            endsAt
            asyncUsageCount
          }
          ... on DiscountAutomaticBxgy {
            title
            summary
            status
            startsAt
            endsAt
            asyncUsageCount
          }
          ... on DiscountAutomaticFreeShipping {
            title
            summary
            status
            startsAt
            endsAt
            asyncUsageCount
          }
          ... on DiscountAutomaticApp {
            title
            status
            startsAt
            endsAt
            asyncUsageCount
          }
          ... on DiscountCodeBasic {
            title
            summary
            status
            startsAt
            endsAt
            asyncUsageCount
            codes(first: 3) {
              nodes { code }
            }
          }
          ... on DiscountCodeBxgy {
            title
            summary
            status
            startsAt
            endsAt
            asyncUsageCount
            codes(first: 3) {
              nodes { code }
            }
          }
          ... on DiscountCodeFreeShipping {
            title
            summary
            status
            startsAt
            endsAt
            asyncUsageCount
            codes(first: 3) {
              nodes { code }
            }
          }
          ... on DiscountCodeApp {
            title
            status
            startsAt
            endsAt
            asyncUsageCount
            codes(first: 3) {
              nodes { code }
            }
          }
        }
      }
    }
  }
`;

async function loadSidekickData() {
  const res = await fetch("shopify:admin/api/graphql.json", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query: SIDEKICK_DATA_QUERY }),
  });

  if (!res.ok) {
    throw new Error(`Shopify Admin GraphQL error (HTTP ${res.status})`);
  }

  const json = await res.json();
  const shop = json?.data?.shop || {};
  const rawSummary = shop?.metafield?.value;

  let summary = null;
  if (rawSummary) {
    try {
      summary = JSON.parse(rawSummary);
    } catch {
      summary = null;
    }
  }

  const liveShopifyDiscounts = (json?.data?.discountNodes?.nodes || []).map(
    (n) => ({
      id: n.id,
      type: n.discount?.__typename || "Discount",
      title: n.discount?.title || "Untitled",
      summary: n.discount?.summary || null,
      status: n.discount?.status || "UNKNOWN",
      startsAt: n.discount?.startsAt || null,
      endsAt: n.discount?.endsAt || null,
      usageCount: n.discount?.asyncUsageCount ?? 0,
      codes: (n.discount?.codes?.nodes || []).map((c) => c.code),
    }),
  );

  return { shop, summary, liveShopifyDiscounts };
}

export default async function extension() {
  shopify.tools.register("list_scheduled_sales", async (input = {}) => {
    const { shop, summary, liveShopifyDiscounts } = await loadSidekickData();

    const statusFilter = String(input.status || "all").toLowerCase();
    const typeFilter = String(input.discountType || "all").toLowerCase();
    const queryText = String(input.query || "").trim().toLowerCase();
    const limit = Math.min(50, Math.max(1, Number(input.limit || 20)));

    const calendarCampaigns = Array.isArray(summary?.campaigns)
      ? summary.campaigns
      : [];

    const filtered = calendarCampaigns
      .filter((c) => {
        if (
          statusFilter !== "all" &&
          String(c.status || "").toLowerCase() !== statusFilter
        ) {
          return false;
        }
        if (
          typeFilter !== "all" &&
          String(c.discountType || "").toLowerCase() !== typeFilter
        ) {
          return false;
        }
        if (queryText) {
          return (
            String(c.name || "").toLowerCase().includes(queryText) ||
            String(c.saleCode || "").toLowerCase().includes(queryText) ||
            String(c.discountCode || "").toLowerCase().includes(queryText)
          );
        }
        return true;
      })
      .slice(0, limit);

    return {
      store: shop.name || "",
      timezone: shop.ianaTimezone || "UTC",
      currencyCode: shop.currencyCode || "USD",
      syncedAt: summary?.syncedAt || null,
      calendarCampaignsCount: filtered.length,
      calendarCampaigns: filtered,
      shopifyDiscounts: liveShopifyDiscounts.slice(0, limit),
    };
  });

  shopify.tools.register("get_sale_analytics", async () => {
    const { shop, summary, liveShopifyDiscounts } = await loadSidekickData();

    return {
      store: shop.name || "",
      currencyCode: shop.currencyCode || "USD",
      syncedAt: summary?.syncedAt || null,
      analytics: summary?.analytics || {
        window: "Last 30 Days",
        currencyCode: shop.currencyCode || "USD",
        totalRevenue: 0,
        totalDiscount: 0,
        totalOrders: 0,
        totalItems: 0,
        activeCampaignsCount: 0,
        scheduledCampaignsCount: 0,
        topProducts: [],
        topCampaigns: [],
      },
      shopifyDiscountUsage: liveShopifyDiscounts.map((d) => ({
        title: d.title,
        status: d.status,
        usageCount: d.usageCount,
      })),
    };
  });
}
