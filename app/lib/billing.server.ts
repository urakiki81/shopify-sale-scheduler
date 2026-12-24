import type { AdminGraphQLClient } from "./metafield-sync.server";

export interface BillingStatus {
  enforced: boolean;
  hasActivePlan: boolean;
  planName: string | null;
  trialDays: number | null;
  isTest: boolean;
  managePlansUrl: string;
}

const ACTIVE_SUBSCRIPTIONS_QUERY = `#graphql
  query ActiveAppSubscriptions {
    currentAppInstallation {
      activeSubscriptions {
        id
        name
        status
        test
        trialDays
      }
    }
  }
`;

/**
 * Checks Shopify Managed Pricing subscription status natively via Admin GraphQL.
 * Set `ENFORCE_BILLING=true` in production once Managed Pricing plans are configured
 * in the Shopify Partner Dashboard.
 */
export async function getShopBillingStatus(
  shop: string,
  admin: AdminGraphQLClient,
): Promise<BillingStatus> {
  const enforced = process.env.ENFORCE_BILLING === "true";
  const storeHandle = shop.replace(/\.myshopify\.com$/i, "");
  const appHandle = process.env.SHOPIFY_APP_HANDLE || "otterwp-sale-scheduler";
  const managePlansUrl = `https://admin.shopify.com/store/${storeHandle}/charges/${appHandle}/pricing_plans`;

  try {
    const res = await admin.graphql(ACTIVE_SUBSCRIPTIONS_QUERY);
    const json = (await res.json()) as {
      data?: {
        currentAppInstallation?: {
          activeSubscriptions?: Array<{
            id: string;
            name: string;
            status: string;
            test: boolean;
            trialDays?: number | null;
          }>;
        };
      };
    };

    const subs =
      json.data?.currentAppInstallation?.activeSubscriptions ?? [];
    // Strictly require ACTIVE status so declined/abandoned PENDING charges
    // never bypass Shopify Managed Pricing gating during App Store review.
    const active = subs.find((s) => s.status === "ACTIVE");

    return {
      enforced,
      hasActivePlan: Boolean(active),
      planName: active?.name ?? null,
      trialDays: active?.trialDays ?? null,
      isTest: Boolean(active?.test),
      managePlansUrl,
    };
  } catch {
    return {
      enforced,
      hasActivePlan: !enforced,
      planName: null,
      trialDays: null,
      isTest: false,
      managePlansUrl,
    };
  }
}
