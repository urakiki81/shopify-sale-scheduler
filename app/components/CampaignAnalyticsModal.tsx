import { useEffect, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Badge,
  Banner,
  BlockStack,
  Box,
  Card,
  DataTable,
  InlineGrid,
  InlineStack,
  Modal,
  Spinner,
  Text,
} from "@shopify/polaris";
import { downloadAuthenticatedCsv } from "../lib/download-csv.client";
import {
  DISCOUNT_TYPE_META,
  type CampaignDTO,
  type DiscountType,
} from "../lib/types";
import { AnalyticsCharts } from "./AnalyticsCharts";

interface CampaignAnalyticsPayload {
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

interface CampaignAnalyticsModalProps {
  campaign: CampaignDTO | null;
  onClose: () => void;
  onEditCampaign?: (campaign: CampaignDTO) => void;
}

export function CampaignAnalyticsModal({
  campaign,
  onClose,
  onEditCampaign,
}: CampaignAnalyticsModalProps) {
  const shopify = useAppBridge();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<CampaignAnalyticsPayload | null>(null);

  useEffect(() => {
    if (!campaign) {
      setData(null);
      setError(null);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(
      `/api/campaigns?analytics=1&campaignId=${encodeURIComponent(campaign.id)}`,
      { cache: "no-store" },
    )
      .then((r) => r.json())
      .then((json: { ok?: boolean; analytics?: CampaignAnalyticsPayload; error?: string }) => {
        if (cancelled) return;
        if (json.ok && json.analytics) {
          setData(json.analytics);
        } else {
          setError(json.error || "Could not load campaign analytics.");
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : "Network error");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [campaign]);

  if (!campaign) return null;

  const meta =
    DISCOUNT_TYPE_META[campaign.discountType as DiscountType] ??
    DISCOUNT_TYPE_META.simple;
  const cfg = (campaign.config ?? {}) as Record<string, unknown>;
  const isCode = cfg.discountMethod === "code";
  const codeLabel =
    isCode && typeof cfg.discountCode === "string" && cfg.discountCode
      ? cfg.discountCode
      : null;

  const handleExportCsv = async () => {
    try {
      await downloadAuthenticatedCsv(
        `/api/campaigns?format=csv&campaignId=${encodeURIComponent(campaign.id)}`,
        `${campaign.saleCode}-analytics.csv`,
      );
      shopify.toast.show("Campaign CSV exported!");
    } catch (err) {
      shopify.toast.show(
        err instanceof Error ? err.message : "CSV export failed",
        { isError: true },
      );
    }
  };

  return (
    <Modal
      open={Boolean(campaign)}
      onClose={onClose}
      title={`Sale Analytics: ${campaign.name}`}
      size="large"
      primaryAction={{
        content: "Export Campaign CSV",
        onAction: handleExportCsv,
      }}
      secondaryActions={[
        ...(onEditCampaign
          ? [
              {
                content: "Edit Sale",
                onAction: () => {
                  const c = campaign;
                  onClose();
                  onEditCampaign(c);
                },
              },
            ]
          : []),
        { content: "Close", onAction: onClose },
      ]}
    >
      <Modal.Section>
        <BlockStack gap="400">
          {/* Header summary strip */}
          <Box
            padding="300"
            background="bg-surface-secondary"
            borderRadius="200"
          >
            <InlineStack align="space-between" blockAlign="center" wrap gap="200">
              <InlineStack gap="200" blockAlign="center" wrap>
                <Badge tone={campaign.status === "active" ? "success" : campaign.status === "scheduled" ? "info" : undefined}>
                  {campaign.status.toUpperCase()}
                </Badge>
                <Badge>{meta.shortLabel}</Badge>
                <Badge tone={isCode ? "attention" : "info"}>
                  {isCode ? (codeLabel ? `Code: ${codeLabel}` : "Code") : "Automatic"}
                </Badge>
                {data?.shopifyUsageCount !== null &&
                  data?.shopifyUsageCount !== undefined && (
                    <Badge tone="success">
                      {`Shopify Redemptions: ${data.shopifyUsageCount}`}
                    </Badge>
                  )}
              </InlineStack>
              <Text as="span" variant="bodySm" tone="subdued">
                {new Date(campaign.startsAt).toLocaleDateString()} –{" "}
                {new Date(campaign.endsAt).toLocaleDateString()} ·{" "}
                <code>{campaign.saleCode}</code>
              </Text>
            </InlineStack>
          </Box>

          {loading && (
            <Box padding="600">
              <InlineStack align="center" gap="200">
                <Spinner size="small" />
                <Text as="span" tone="subdued">
                  Loading campaign performance…
                </Text>
              </InlineStack>
            </Box>
          )}

          {error && (
            <Banner tone="critical">
              <p>{error}</p>
            </Banner>
          )}

          {!loading && data && (
            <BlockStack gap="400">
              <InlineGrid columns={{ xs: 2, md: 4 }} gap="300">
                <Card>
                  <BlockStack gap="100">
                    <Text as="p" variant="bodySm" tone="subdued">
                      Campaign Revenue
                    </Text>
                    <Text as="p" variant="headingLg">
                      {data.currencyCode} {data.totalRevenue.toFixed(2)}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text as="p" variant="bodySm" tone="subdued">
                      Discounts Given
                    </Text>
                    <Text as="p" variant="headingLg">
                      {data.currencyCode} {data.totalDiscount.toFixed(2)}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text as="p" variant="bodySm" tone="subdued">
                      Orders / Uses
                    </Text>
                    <Text as="p" variant="headingLg">
                      {data.totalOrders}
                    </Text>
                  </BlockStack>
                </Card>

                <Card>
                  <BlockStack gap="100">
                    <Text as="p" variant="bodySm" tone="subdued">
                      Units Sold · Avg Order
                    </Text>
                    <Text as="p" variant="headingMd">
                      {data.totalItems} units
                    </Text>
                    <Text as="p" variant="bodySm" tone="subdued">
                      AOV: {data.currencyCode}{" "}
                      {data.averageOrderValue.toFixed(2)}
                    </Text>
                  </BlockStack>
                </Card>
              </InlineGrid>

              <AnalyticsCharts
                dailySeries={data.dailySeries}
                topProducts={data.topProducts}
                currencyCode={data.currencyCode}
              />

              <Card>
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Recent Attributed Orders
                  </Text>
                  {data.recentOrders.length === 0 ? (
                    <Text as="p" variant="bodySm" tone="subdued">
                      {data.shopifyUsageCount && data.shopifyUsageCount > 0
                        ? `Shopify reports ${data.shopifyUsageCount} redemption(s) on this discount. Enable order webhooks (Protected Customer Data Level 1) to see per-order revenue & product breakdowns here.`
                        : "No attributed orders recorded for this campaign yet."}
                    </Text>
                  ) : (
                    <DataTable
                      columnContentTypes={[
                        "text",
                        "text",
                        "numeric",
                        "numeric",
                        "numeric",
                      ]}
                      headings={[
                        "Order",
                        "Date",
                        "Units",
                        "Revenue",
                        "Discount",
                      ]}
                      rows={data.recentOrders.map((o) => [
                        o.orderName,
                        new Date(o.orderCreatedAt).toLocaleString(),
                        String(o.itemsCount),
                        `${data.currencyCode} ${o.revenue.toFixed(2)}`,
                        `${data.currencyCode} ${o.discountTotal.toFixed(2)}`,
                      ])}
                    />
                  )}
                </BlockStack>
              </Card>
            </BlockStack>
          )}
        </BlockStack>
      </Modal.Section>
    </Modal>
  );
}
