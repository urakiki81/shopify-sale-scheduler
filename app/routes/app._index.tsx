import { useEffect, useRef, useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useRevalidator } from "react-router";
import {
  Badge,
  BlockStack,
  Card,
  InlineGrid,
  InlineStack,
  Page,
  Text,
} from "@shopify/polaris";
import prisma from "../db.server";
import { CalendarWorkspace } from "../components/CalendarWorkspace";
import { OnboardingChecklistCard } from "../components/OnboardingChecklistCard";
import { getShopBillingStatus } from "../lib/billing.server";
import { listCampaigns } from "../lib/campaign-service.server";
import { reconcileShopifyDiscounts } from "../lib/discount-importer.server";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  let settings = await prisma.shopSettings.findUnique({ where: { shop } });
  if (!settings) {
    // Bootstrap shop timezone & currency natively from Shopify Admin GraphQL
    try {
      const res = await admin.graphql(`#graphql
        query BootstrapShop {
          shop { ianaTimezone currencyCode }
        }
      `);
      const json = (await res.json()) as {
        data?: { shop?: { ianaTimezone: string; currencyCode: string } };
      };
      const ianaTimezone = json.data?.shop?.ianaTimezone || "UTC";
      const currencyCode = json.data?.shop?.currencyCode || "USD";
      settings = await prisma.shopSettings.upsert({
        where: { shop },
        create: { shop, ianaTimezone, currencyCode },
        update: { ianaTimezone, currencyCode },
      });
    } catch {
      settings = await prisma.shopSettings.upsert({
        where: { shop },
        create: { shop },
        update: {},
      });
    }
  }

  // Reconcile stored discounts against Shopify Admin (verifies existing GIDs,
  // restores app-function discounts removed by Shopify on app uninstall once
  // billing is active, and imports any native Shopify Discounts created outside OtterWP).
  const billing = await getShopBillingStatus(shop, admin);
  await reconcileShopifyDiscounts(shop, admin, {
    canCreateDiscounts: !billing.enforced || billing.hasActivePlan,
  }).catch(() => {});

  const [campaigns, agg] = await Promise.all([
    listCampaigns(shop),
    prisma.campaign.aggregate({
      where: { shop },
      _count: { _all: true },
      _max: { updatedAt: true },
    }),
  ]);
  const dataVersion = `${agg._count._all}:${agg._max.updatedAt?.getTime() ?? 0}`;

  let showRetailHolidays = true;
  try {
    const parsedDisplay = JSON.parse(settings.displaySettingsJson || "{}") as {
      showRetailHolidays?: boolean;
    };
    if (parsedDisplay.showRetailHolidays === false) {
      showRetailHolidays = false;
    }
  } catch {
    // default true
  }

  return {
    shop,
    apiKey: process.env.SHOPIFY_API_KEY || "",
    currencyCode: settings.currencyCode,
    ianaTimezone: settings.ianaTimezone,
    hasDiscountNode: Boolean(settings.shopifyDiscountId),
    lastCronRunAt: settings.lastCronRunAt?.toISOString() ?? null,
    showRetailHolidays,
    onboardingDismissed: settings.onboardingDismissed,
    dataVersion,
    campaigns,
  };
};

export default function AppCalendarPage() {
  const data = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const versionRef = useRef(data.dataVersion);
  const [onboardingDismissed, setOnboardingDismissed] = useState(
    data.onboardingDismissed,
  );

  useEffect(() => {
    versionRef.current = data.dataVersion;
  }, [data.dataVersion]);

  // Live auto-sync: silently detects external changes (Sidekick actions,
  // Shopify Discounts webhooks, or edits in another tab) and updates the
  // calendar live without a manual browser refresh.
  useEffect(() => {
    let active = true;
    let inFlight = false;

    const checkForUpdates = async () => {
      if (!active || inFlight) return;
      if (document.visibilityState !== "visible") return;
      if (revalidator.state !== "idle") return;
      inFlight = true;
      try {
        const res = await fetch("/api/campaigns?check=1", {
          cache: "no-store",
        });
        if (!res.ok) return;
        const json = (await res.json()) as { ok?: boolean; version?: string };
        if (
          active &&
          json.ok &&
          json.version &&
          json.version !== versionRef.current
        ) {
          versionRef.current = json.version;
          revalidator.revalidate();
        }
      } catch {
        // Ignore transient network/dev-tunnel blips
      } finally {
        inFlight = false;
      }
    };

    const timer = window.setInterval(checkForUpdates, 3000);
    const onFocus = () => {
      void checkForUpdates();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void checkForUpdates();
      }
    };

    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      active = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [revalidator]);

  const activeCount = data.campaigns.filter((c) => c.status === "active").length;
  const scheduledCount = data.campaigns.filter(
    (c) => c.status === "scheduled",
  ).length;
  const syncedDiscountsCount = data.campaigns.filter(
    (c) => Boolean(c.shopifyDiscountId),
  ).length;

  return (
    <Page
      title="Sale Scheduler Calendar"
      subtitle="Click any day to schedule a sale, drag or resize events to reschedule, or right-click for quick actions."
      fullWidth
    >
      <BlockStack gap="400">
        <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Active Campaigns
              </Text>
              <InlineStack align="space-between" blockAlign="center">
                <Text as="p" variant="headingLg">
                  {activeCount}
                </Text>
                <Badge tone="success">Live</Badge>
              </InlineStack>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Upcoming Scheduled
              </Text>
              <InlineStack align="space-between" blockAlign="center">
                <Text as="p" variant="headingLg">
                  {scheduledCount}
                </Text>
                <Badge tone="info">Queued</Badge>
              </InlineStack>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Synced in Shopify Discounts
              </Text>
              <InlineStack align="space-between" blockAlign="center">
                <Text as="p" variant="headingLg">
                  {syncedDiscountsCount}
                </Text>
                <Badge tone="success">Native</Badge>
              </InlineStack>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Store Timezone &amp; Engine
              </Text>
              <Text as="p" variant="bodyMd" fontWeight="semibold">
                {data.ianaTimezone} ({data.currencyCode})
              </Text>
              <Text as="p" variant="bodySm" tone="subdued">
                Two-Way Shopify Discounts &amp; Sidekick Connected
              </Text>
            </BlockStack>
          </Card>
        </InlineGrid>

        {!onboardingDismissed && (
          <OnboardingChecklistCard
            shop={data.shop}
            apiKey={data.apiKey}
            hasCampaigns={data.campaigns.length > 0}
            onDismissed={() => setOnboardingDismissed(true)}
            onSyncNow={async () => {
              await fetch("/api/campaigns", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ intent: "sync_now" }),
              });
              revalidator.revalidate();
            }}
          />
        )}

        <CalendarWorkspace
          campaigns={data.campaigns}
          currencyCode={data.currencyCode}
          initialShowHolidays={data.showRetailHolidays}
          onRefresh={() => revalidator.revalidate()}
        />
      </BlockStack>
    </Page>
  );
}
