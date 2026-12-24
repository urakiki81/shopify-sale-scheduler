import { BlockStack, Box, Card, InlineStack, Text } from "@shopify/polaris";

interface DailyPoint {
  date: string;
  label: string;
  revenue: number;
  discount: number;
}

interface TopProduct {
  title: string;
  units: number;
  revenue: number;
}

export function AnalyticsCharts({
  dailySeries,
  topProducts,
  currencyCode,
}: {
  dailySeries: DailyPoint[];
  topProducts: TopProduct[];
  currencyCode: string;
}) {
  const maxRevenue = Math.max(10, ...dailySeries.map((d) => d.revenue));
  const maxProductRev = Math.max(10, ...topProducts.map((p) => p.revenue));

  return (
    <BlockStack gap="400">
      <Card>
        <BlockStack gap="300">
          <InlineStack align="space-between" blockAlign="center">
            <Text as="h2" variant="headingMd">
              Daily Campaign Revenue ({currencyCode})
            </Text>
            <InlineStack gap="300">
              <span style={{ fontSize: 12, color: "#008060", fontWeight: 600 }}>
                ■ Revenue
              </span>
              <span style={{ fontSize: 12, color: "#f59e0b", fontWeight: 600 }}>
                ■ Discounts Given
              </span>
            </InlineStack>
          </InlineStack>

          <div
            style={{
              display: "flex",
              alignItems: "flex-end",
              gap: 4,
              height: 190,
              padding: "12px 4px 4px",
              borderBottom: "1px solid #e5e7eb",
              overflowX: "auto",
            }}
          >
            {dailySeries.map((pt) => {
              const revHeight = Math.max(
                2,
                Math.round((pt.revenue / maxRevenue) * 155),
              );
              const discHeight = Math.max(
                0,
                Math.round((pt.discount / maxRevenue) * 155),
              );
              return (
                <div
                  key={pt.date}
                  title={`${pt.label}: Revenue ${currencyCode} ${pt.revenue.toFixed(2)} | Discount ${currencyCode} ${pt.discount.toFixed(2)}`}
                  style={{
                    flex: "1 0 14px",
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "center",
                    gap: 4,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "flex-end",
                      gap: 2,
                      height: 160,
                    }}
                  >
                    <div
                      style={{
                        width: 8,
                        height: revHeight,
                        background: "#008060",
                        borderRadius: "3px 3px 0 0",
                      }}
                    />
                    {discHeight > 0 && (
                      <div
                        style={{
                          width: 5,
                          height: discHeight,
                          background: "#f59e0b",
                          borderRadius: "3px 3px 0 0",
                        }}
                      />
                    )}
                  </div>
                  <span
                    style={{
                      fontSize: 9,
                      color: "#6b7280",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {pt.label.slice(-2)}
                  </span>
                </div>
              );
            })}
          </div>
        </BlockStack>
      </Card>

      <Card>
        <BlockStack gap="300">
          <Text as="h2" variant="headingMd">
            Top Performing Sale Products
          </Text>
          {topProducts.length === 0 ? (
            <Text as="p" tone="subdued">
              No attributed campaign orders yet. Orders captured via Shopify
              webhooks will appear here automatically.
            </Text>
          ) : (
            <BlockStack gap="300">
              {topProducts.map((p) => {
                const pct = Math.min(100, Math.round((p.revenue / maxProductRev) * 100));
                return (
                  <Box key={p.title}>
                    <InlineStack align="space-between">
                      <Text as="span" variant="bodyMd" fontWeight="medium">
                        {p.title}
                      </Text>
                      <Text as="span" variant="bodySm" tone="subdued">
                        {p.units} units · {currencyCode} {p.revenue.toFixed(2)}
                      </Text>
                    </InlineStack>
                    <div
                      style={{
                        height: 8,
                        background: "#e5e7eb",
                        borderRadius: 999,
                        marginTop: 4,
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${pct}%`,
                          height: "100%",
                          background: "#2563eb",
                          borderRadius: 999,
                        }}
                      />
                    </div>
                  </Box>
                );
              })}
            </BlockStack>
          )}
        </BlockStack>
      </Card>
    </BlockStack>
  );
}
