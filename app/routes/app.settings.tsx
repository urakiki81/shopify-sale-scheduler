import { useState } from "react";
import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Badge,
  BlockStack,
  Button,
  Card,
  Checkbox,
  Divider,
  InlineGrid,
  InlineStack,
  Page,
  Select,
  Text,
  TextField,
} from "@shopify/polaris";
import prisma from "../db.server";
import { getShopBillingStatus } from "../lib/billing.server";
import { reconcileShopifyDiscounts } from "../lib/discount-importer.server";
import { syncShopMetafieldsAndDiscountFunction } from "../lib/metafield-sync.server";
import {
  DEFAULT_DISPLAY_SETTINGS,
  type DisplaySettings,
} from "../lib/types";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  const billing = await getShopBillingStatus(shop, admin);

  // Verify stored Shopify Discount nodes exist and restore any missing active
  // app-function discounts before computing the synced campaigns count.
  await reconcileShopifyDiscounts(shop, admin, {
    canCreateDiscounts: !billing.enforced || billing.hasActivePlan,
  }).catch(() => {});

  const [shopSettings, activeCatalogCount, syncedDiscountsCount] =
    await Promise.all([
      prisma.shopSettings.findUnique({ where: { shop } }),
      prisma.campaign.count({ where: { shop, priceApplied: true } }),
      prisma.campaign.count({
        where: { shop, shopifyDiscountId: { not: null } },
      }),
    ]);

  let displaySettings: DisplaySettings = { ...DEFAULT_DISPLAY_SETTINGS };
  try {
    displaySettings = {
      ...DEFAULT_DISPLAY_SETTINGS,
      ...(JSON.parse(shopSettings?.displaySettingsJson || "{}") as Partial<DisplaySettings>),
    };
  } catch {
    // keep defaults
  }

  return {
    shop,
    apiKey: process.env.SHOPIFY_API_KEY || "",
    displaySettings,
    billing,
    activeCatalogCount,
    syncedDiscountsCount,
    ianaTimezone: shopSettings?.ianaTimezone ?? "UTC",
    currencyCode: shopSettings?.currencyCode ?? "USD",
  };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  if (process.env.ENFORCE_BILLING === "true") {
    const billing = await getShopBillingStatus(shop, admin);
    if (!billing.hasActivePlan) {
      return Response.json(
        {
          ok: false,
          error:
            "An active subscription plan is required. Please choose a plan in Shopify Admin.",
          managePlansUrl: billing.managePlansUrl,
        },
        { status: 402 },
      );
    }
  }

  let body: { displaySettings?: Partial<DisplaySettings> };
  try {
    body = (await request.json()) as {
      displaySettings?: Partial<DisplaySettings>;
    };
  } catch {
    return Response.json(
      { ok: false, error: "Invalid JSON payload." },
      { status: 400 },
    );
  }

  const sanitizedDisplay: DisplaySettings = {
    ...DEFAULT_DISPLAY_SETTINGS,
    ...(body.displaySettings ?? {}),
  };

  await prisma.shopSettings.upsert({
    where: { shop },
    create: {
      shop,
      displaySettingsJson: JSON.stringify(sanitizedDisplay),
    },
    update: {
      displaySettingsJson: JSON.stringify(sanitizedDisplay),
    },
  });

  const syncRes = await syncShopMetafieldsAndDiscountFunction(shop, admin);
  return Response.json({ ok: true, syncRes });
};

export default function SettingsPage() {
  const data = useLoaderData<typeof loader>();
  const shopify = useAppBridge();

  const [display, setDisplay] = useState<DisplaySettings>(data.displaySettings);
  const [savingDisplay, setSavingDisplay] = useState(false);
  const [restoringPrices, setRestoringPrices] = useState(false);

  const updateField = <K extends keyof DisplaySettings>(
    key: K,
    value: DisplaySettings[K],
  ) => {
    setDisplay((prev) => ({ ...prev, [key]: value }));
  };

  const handleSaveDisplay = async () => {
    setSavingDisplay(true);
    try {
      const res = await fetch("/app/settings", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ displaySettings: display }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string };
      if (json.ok) {
        shopify.toast.show(
          "Storefront settings saved & synced to Shop Metafields!",
        );
      } else {
        shopify.toast.show(json.error || "Failed to save settings.", {
          isError: true,
        });
      }
    } finally {
      setSavingDisplay(false);
    }
  };

  const storeHandle = data.shop.replace(/\.myshopify\.com$/i, "");
  const themeEditorUrl = data.apiKey
    ? `https://admin.shopify.com/store/${storeHandle}/themes/current/editor?context=apps&activateAppId=${encodeURIComponent(data.apiKey)}/app-embed`
    : `https://admin.shopify.com/store/${storeHandle}/themes/current/editor?context=apps`;

  return (
    <Page
      title="Settings"
      subtitle="Customize calendar display, storefront progress bars, BOGO badges, tier tables, and native Shopify Sidekick integration."
      primaryAction={{
        content: "Save Settings",
        loading: savingDisplay,
        onAction: handleSaveDisplay,
      }}
    >
      <BlockStack gap="500">
        {/* Native Shopify Integration Status */}
        <Card>
          <BlockStack gap="300">
            <Text as="h2" variant="headingMd">
              Native Shopify Storefront &amp; Checkout Integration
            </Text>
            <InlineStack align="space-between" blockAlign="center" wrap>
              <BlockStack gap="100">
                <Text as="p" variant="bodyMd">
                  <strong>Native Shopify Discounts:</strong>{" "}
                  Connected ({data.syncedDiscountsCount} synced{" "}
                  {data.syncedDiscountsCount === 1 ? "campaign" : "campaigns"})
                </Text>
                <Text as="p" variant="bodyMd">
                  <strong>Subscription Plan:</strong>{" "}
                  {data.billing.planName
                    ? `${data.billing.planName}${data.billing.isTest ? " (Test)" : ""}`
                    : data.billing.enforced
                      ? "No active plan"
                      : "Free / Development Store"}
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Enable the OtterWP Sale Scheduler App Embed and drag-and-drop
                  Progress Bar, Promo Badges, and Bulk Tier Table blocks
                  directly inside the Shopify Theme Editor.
                </Text>
              </BlockStack>
              <InlineStack gap="200">
                <Button url={data.billing.managePlansUrl} target="_top">
                  Manage Plan
                </Button>
                <Button variant="primary" url={themeEditorUrl} target="_top">
                  Enable Storefront Embed
                </Button>
              </InlineStack>
            </InlineStack>

            <Divider />

            <InlineStack align="space-between" blockAlign="center" wrap>
              <BlockStack gap="050">
                <Text as="p" variant="bodyMd" fontWeight="semibold">
                  Safety Price Restoration ({data.activeCatalogCount} active
                  catalog sales)
                </Text>
                <Text as="p" variant="bodySm" tone="subdued">
                  Instantly restores all snapshotted variant prices and
                  compare-at prices back to their originals and pauses active
                  Simple Sales (recommended before uninstalling the app).
                </Text>
              </BlockStack>
              <Button
                tone="critical"
                loading={restoringPrices}
                disabled={data.activeCatalogCount === 0}
                onClick={async () => {
                  setRestoringPrices(true);
                  try {
                    const res = await fetch("/api/campaigns", {
                      method: "POST",
                      headers: { "Content-Type": "application/json" },
                      body: JSON.stringify({ intent: "restore_all_prices" }),
                    });
                    const json = (await res.json()) as {
                      ok: boolean;
                      restoredCampaigns?: number;
                      restoredVariants?: number;
                    };
                    if (json.ok) {
                      shopify.toast.show(
                        `Restored ${json.restoredVariants ?? 0} variants across ${json.restoredCampaigns ?? 0} campaigns.`,
                      );
                    }
                  } finally {
                    setRestoringPrices(false);
                  }
                }}
              >
                Restore All Active Prices
              </Button>
            </InlineStack>
          </BlockStack>
        </Card>

        {/* Native Shopify Sidekick Integration */}
        <Card>
          <BlockStack gap="300">
            <InlineStack align="space-between" blockAlign="center">
              <Text as="h2" variant="headingMd">
                Shopify Sidekick Integration
              </Text>
              <Badge tone="success">Built-in · No API Key Needed</Badge>
            </InlineStack>
            <Text as="p" variant="bodyMd" tone="subdued">
              OtterWP Sale Scheduler connects directly to{" "}
              <strong>Shopify Sidekick</strong> — no external OpenAI, Gemini, or
              Claude API keys required. Open the Sidekick icon in the top-right
              of your Shopify Admin and try asking:
            </Text>
            <ul style={{ margin: "0 0 0 18px", padding: 0, lineHeight: 1.7 }}>
              <li>
                &ldquo;What sales do I have scheduled this month in OtterWP Sale
                Scheduler?&rdquo;
              </li>
              <li>
                &ldquo;Show my top performing sale campaigns and revenue.&rdquo;
              </li>
              <li>
                &ldquo;Create a new scheduled discount in OtterWP Sale
                Scheduler.&rdquo;
              </li>
            </ul>
          </BlockStack>
        </Card>

        {/* Storefront Progress Bars & Widgets */}
        <Card>
          <BlockStack gap="400">
            <Text as="h2" variant="headingMd">
              Calendar Display Settings
            </Text>
            <Checkbox
              label="Show Retail Holidays on Calendar"
              helpText="Displays subtle holiday tags next to date numbers (Black Friday, Cyber Monday, Valentine's Day, Christmas, etc.) for campaign planning."
              checked={display.showRetailHolidays}
              onChange={(v) => updateField("showRetailHolidays", v)}
            />

            <Divider />

            <Text as="h2" variant="headingMd">
              Storefront Sale Badges &amp; Live Sale Price Preview
            </Text>
            <Text as="p" variant="bodySm" tone="subdued">
              Automatically show Sale badges and live crossed-out sale prices on
              product pages and collection cards when using Shopify Native
              Automatic Discounts (without altering catalog prices or causing
              double discounts at checkout).
            </Text>
            <InlineStack gap="400" wrap>
              <Checkbox
                label="Show Sale badges on product & collection cards"
                checked={display.storefrontShowSaleBadges}
                onChange={(v) => updateField("storefrontShowSaleBadges", v)}
              />
              <Checkbox
                label="Show live discounted sale price (strikethrough original price)"
                checked={display.storefrontShowSalePrices}
                onChange={(v) => updateField("storefrontShowSalePrices", v)}
              />
            </InlineStack>
            <InlineGrid columns={{ xs: 2, md: 3 }} gap="300">
              {(
                [
                  ["Sale Badge Background", "saleBadgeBgColor"],
                  ["Sale Badge Text", "saleBadgeTextColor"],
                  ["Sale Price Color", "salePriceColor"],
                ] as const
              ).map(([label, key]) => (
                <label
                  key={key}
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <Text as="span" variant="bodySm">
                    {label}
                  </Text>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="color"
                      value={display[key]}
                      onChange={(e) => updateField(key, e.target.value)}
                      style={{
                        width: 36,
                        height: 32,
                        border: "1px solid #d1d5db",
                        borderRadius: 6,
                        cursor: "pointer",
                      }}
                    />
                    <Text as="span" variant="bodySm" tone="subdued">
                      {display[key]}
                    </Text>
                  </div>
                </label>
              ))}
            </InlineGrid>

            <Divider />

            <Text as="h2" variant="headingMd">
              Auto-Synced Storefront Announcement Bar &amp; Countdown Timer
            </Text>
            <Text as="p" variant="bodySm" tone="subdued">
              Automatically displays a live top announcement bar and product
              countdown timer whenever a scheduled sale is active — and
              automatically hides them the instant the sale ends.
            </Text>
            <InlineStack gap="400" wrap>
              <Checkbox
                label="Enable auto-synced announcement bar"
                checked={display.announcementBarEnabled}
                onChange={(v) => updateField("announcementBarEnabled", v)}
              />
              <Checkbox
                label="Allow shoppers to dismiss banner"
                checked={display.announcementBarDismissible}
                onChange={(v) => updateField("announcementBarDismissible", v)}
              />
              <Checkbox
                label="Enable product countdown timer block"
                checked={display.countdownEnabled}
                onChange={(v) => updateField("countdownEnabled", v)}
              />
            </InlineStack>
            <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
              <TextField
                label="Announcement Bar Template"
                value={display.announcementBarTemplate}
                onChange={(v) => updateField("announcementBarTemplate", v)}
                helpText="Tokens: {campaign_name}, {offer_summary}, {countdown}, {code}"
                autoComplete="off"
              />
              <TextField
                label="Countdown Timer Label"
                value={display.countdownLabel}
                onChange={(v) => updateField("countdownLabel", v)}
                helpText="Shown next to campaign name on product countdown blocks"
                autoComplete="off"
              />
            </InlineGrid>
            <InlineGrid columns={{ xs: 2, md: 6 }} gap="300">
              {(
                [
                  ["Bar Background", "announcementBarBgColor"],
                  ["Bar Text", "announcementBarTextColor"],
                  ["Bar Timer Accent", "announcementBarAccentColor"],
                  ["Timer Background", "countdownBgColor"],
                  ["Timer Text", "countdownTextColor"],
                  ["Timer Accent", "countdownAccentColor"],
                ] as const
              ).map(([label, key]) => (
                <label
                  key={key}
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <Text as="span" variant="bodySm">
                    {label}
                  </Text>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="color"
                      value={display[key]}
                      onChange={(e) => updateField(key, e.target.value)}
                      style={{
                        width: 36,
                        height: 32,
                        border: "1px solid #d1d5db",
                        borderRadius: 6,
                        cursor: "pointer",
                      }}
                    />
                    <Text as="span" variant="bodySm" tone="subdued">
                      {display[key]}
                    </Text>
                  </div>
                </label>
              ))}
            </InlineGrid>

            <Divider />

            <Text as="h2" variant="headingMd">
              Total Spend Progress Bar
            </Text>
            <Checkbox
              label="Show Total Spend progress bar on storefront"
              checked={display.totalSpendShowProgressBar}
              onChange={(v) => updateField("totalSpendShowProgressBar", v)}
            />
            <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
              <TextField
                label="Progress Message Template"
                value={display.totalSpendCustomHtml}
                onChange={(v) => updateField("totalSpendCustomHtml", v)}
                helpText="Tokens: {amount_left}, {total_needed}, {total_spent_discount}"
                autoComplete="off"
              />
              <TextField
                label="Qualified Message"
                value={display.totalSpendQualifiedMessage}
                onChange={(v) => updateField("totalSpendQualifiedMessage", v)}
                autoComplete="off"
              />
            </InlineGrid>
            <InlineGrid columns={{ xs: 2, md: 4 }} gap="300">
              {(
                [
                  ["Bar Fill Color", "totalSpendProgressColor"],
                  ["Bar Track Color", "totalSpendProgressBgColor"],
                  ["Background Color", "totalSpendBgColor"],
                  ["Text Color", "totalSpendTextColor"],
                ] as const
              ).map(([label, key]) => (
                <label
                  key={key}
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <Text as="span" variant="bodySm">
                    {label}
                  </Text>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="color"
                      value={display[key]}
                      onChange={(e) => updateField(key, e.target.value)}
                      style={{
                        width: 40,
                        height: 34,
                        border: "1px solid #d1d5db",
                        borderRadius: 6,
                        cursor: "pointer",
                      }}
                    />
                    <Text as="span" variant="bodySm" tone="subdued">
                      {display[key]}
                    </Text>
                  </div>
                </label>
              ))}
            </InlineGrid>

            <Divider />

            <Text as="h2" variant="headingMd">
              Free Gift &amp; Free Shipping Progress Bars
            </Text>
            <InlineGrid columns={{ xs: 1, md: 2 }} gap="300">
              <TextField
                label="Free Gift Progress Message"
                value={display.freeProductCustomHtml}
                onChange={(v) => updateField("freeProductCustomHtml", v)}
                helpText="Tokens: {amount_left}, {free_product}"
                autoComplete="off"
              />
              <TextField
                label="Free Gift Qualified Message"
                value={display.freeProductQualifiedMessage}
                onChange={(v) => updateField("freeProductQualifiedMessage", v)}
                autoComplete="off"
              />
              <TextField
                label="Free Shipping Progress Message"
                value={display.freeShippingCustomHtml}
                onChange={(v) => updateField("freeShippingCustomHtml", v)}
                helpText="Tokens: {amount_left}"
                autoComplete="off"
              />
              <TextField
                label="Free Shipping Qualified Message"
                value={display.freeShippingQualifiedMessage}
                onChange={(v) => updateField("freeShippingQualifiedMessage", v)}
                autoComplete="off"
              />
            </InlineGrid>

            <Divider />

            <Text as="h2" variant="headingMd">
              BOGO Badges, Popup Modal &amp; Bulk Tier Table / Chips
            </Text>
            <InlineStack gap="400" wrap>
              <Checkbox
                label="Show automatic BOGO claim modal when qualifying buy item is added to cart"
                checked={display.bogoModalEnabled}
                onChange={(v) => updateField("bogoModalEnabled", v)}
              />
              <Checkbox
                label="Show 1-click 'Add Tier Quantity to Cart' button on Bulk widget"
                helpText="Lets shoppers claim a bulk tier in 1 click even if your theme hides the quantity box."
                checked={display.bulkShowQuickAddButton}
                onChange={(v) => updateField("bulkShowQuickAddButton", v)}
              />
            </InlineStack>
            <InlineGrid columns={{ xs: 1, md: 3 }} gap="300">
              <TextField
                label="BOGO Buy Badge Text"
                value={display.bogoShopBadgeBuyText}
                onChange={(v) => updateField("bogoShopBadgeBuyText", v)}
                autoComplete="off"
              />
              <TextField
                label="BOGO Reward Badge Text"
                value={display.bogoShopBadgeGetText}
                onChange={(v) => updateField("bogoShopBadgeGetText", v)}
                autoComplete="off"
              />
              <TextField
                label="BOGO Modal Title"
                value={display.bogoModalTitle}
                onChange={(v) => updateField("bogoModalTitle", v)}
                autoComplete="off"
              />
              <Select
                label="Bulk Product Page Style"
                options={[
                  {
                    label: "Pricing Table (Detailed quantity & price rows)",
                    value: "table",
                  },
                  {
                    label: "Tier Badges / Chips (Compact clickable pills)",
                    value: "badges",
                  },
                  { label: "Hidden (Do not display on product page)", value: "none" },
                ]}
                value={display.bulkDiscountDisplayStyle}
                onChange={(v) =>
                  updateField(
                    "bulkDiscountDisplayStyle",
                    v as "table" | "badges" | "none",
                  )
                }
              />
              <TextField
                label="Bulk Widget Heading"
                value={display.bulkDiscountTitle}
                onChange={(v) => updateField("bulkDiscountTitle", v)}
                autoComplete="off"
              />
              <TextField
                label="Bulk Best Value Label"
                value={display.bulkDiscountBestValueText}
                onChange={(v) => updateField("bulkDiscountBestValueText", v)}
                autoComplete="off"
              />
            </InlineGrid>
            <InlineGrid columns={{ xs: 2, md: 5 }} gap="300">
              {(
                [
                  ["Bulk Accent / Highlight", "bulkAccentColor"],
                  ["Highlight Text", "bulkHighlightTextColor"],
                  ["Bulk Background", "bulkBgColor"],
                  ["Bulk Text", "bulkTextColor"],
                  ["Bulk Border", "bulkBorderColor"],
                ] as const
              ).map(([label, key]) => (
                <label
                  key={key}
                  style={{ display: "flex", flexDirection: "column", gap: 6 }}
                >
                  <Text as="span" variant="bodySm">
                    {label}
                  </Text>
                  <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
                    <input
                      type="color"
                      value={display[key]}
                      onChange={(e) => updateField(key, e.target.value)}
                      style={{
                        width: 36,
                        height: 32,
                        border: "1px solid #d1d5db",
                        borderRadius: 6,
                        cursor: "pointer",
                      }}
                    />
                    <Text as="span" variant="bodySm" tone="subdued">
                      {display[key]}
                    </Text>
                  </div>
                </label>
              ))}
            </InlineGrid>
          </BlockStack>
        </Card>
      </BlockStack>
    </Page>
  );
}
