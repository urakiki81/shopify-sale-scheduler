import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Badge,
  BlockStack,
  Card,
  DataTable,
  InlineGrid,
  Page,
  Text,
} from "@shopify/polaris";
import { AnalyticsCharts } from "../components/AnalyticsCharts";
import {
  getMonthlyAnalytics,
  reconcileLegacyOrderAttributions,
} from "../lib/analytics.server";
import { downloadAuthenticatedCsv } from "../lib/download-csv.client";
import { DISCOUNT_TYPE_META, type DiscountType } from "../lib/types";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  await reconcileLegacyOrderAttributions(session.shop, admin);
  const analytics = await getMonthlyAnalytics(session.shop, 30);
  return { analytics };
};

export default function AnalyticsPage() {
  const { analytics } = useLoaderData<typeof loader>();
  const shopify = useAppBridge();

  const rows = analytics.campaignBreakdown.map((c) => {
    const meta =
      DISCOUNT_TYPE_META[c.discountType as DiscountType] ??
      DISCOUNT_TYPE_META.simple;
    return [
      c.name,
      meta.shortLabel,
      <Badge key={c.id} tone={c.status === "active" ? "success" : undefined}>
        {c.status}
      </Badge>,
      String(c.orders),
      String(c.items),
      `${analytics.currencyCode} ${c.revenue.toFixed(2)}`,
      `${analytics.currencyCode} ${c.discount.toFixed(2)}`,
    ];
  });

  return (
    <Page
      title="Sale Analytics"
      subtitle={`Performance overview (${analytics.monthLabel}) tracked automatically via Shopify order webhooks.`}
      secondaryActions={[
        {
          content: "Export Analytics CSV",
          onAction: async () => {
            try {
              await downloadAuthenticatedCsv(
                "/api/campaigns?format=csv",
                "sale-analytics-export.csv",
              );
              shopify.toast.show("Analytics CSV downloaded!");
            } catch (err) {
              shopify.toast.show(
                err instanceof Error ? err.message : "CSV export failed",
                { isError: true },
              );
            }
          },
        },
      ]}
      fullWidth
    >
      <BlockStack gap="400">
        <InlineGrid columns={{ xs: 1, sm: 2, md: 4 }} gap="300">
          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Campaign Revenue
              </Text>
              <Text as="p" variant="headingLg">
                {analytics.currencyCode} {analytics.totalRevenue.toFixed(2)}
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Total Discounts Given
              </Text>
              <Text as="p" variant="headingLg">
                {analytics.currencyCode} {analytics.totalDiscount.toFixed(2)}
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Attributed Orders
              </Text>
              <Text as="p" variant="headingLg">
                {analytics.totalOrders}
              </Text>
            </BlockStack>
          </Card>

          <Card>
            <BlockStack gap="100">
              <Text as="p" variant="bodySm" tone="subdued">
                Sale Units Sold
              </Text>
              <Text as="p" variant="headingLg">
                {analytics.totalItems}
              </Text>
            </BlockStack>
          </Card>
        </InlineGrid>

        <AnalyticsCharts
          dailySeries={analytics.dailySeries}
          topProducts={analytics.topProducts}
          currencyCode={analytics.currencyCode}
        />

        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">
              Per-Campaign Breakdown
            </Text>
            {rows.length === 0 ? (
              <Text as="p" tone="subdued">
                No campaigns created yet.
              </Text>
            ) : (
              <DataTable
                columnContentTypes={[
                  "text",
                  "text",
                  "text",
                  "numeric",
                  "numeric",
                  "numeric",
                  "numeric",
                ]}
                headings={[
                  "Campaign",
                  "Type",
                  "Status",
                  "Orders",
                  "Units",
                  "Revenue",
                  "Discounts",
                ]}
                rows={rows}
              />
            )}
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
