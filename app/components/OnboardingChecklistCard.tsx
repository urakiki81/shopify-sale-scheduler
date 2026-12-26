import { useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Badge,
  BlockStack,
  Box,
  Button,
  Card,
  InlineGrid,
  InlineStack,
  Text,
} from "@shopify/polaris";

interface OnboardingChecklistCardProps {
  shop: string;
  apiKey?: string;
  hasCampaigns: boolean;
  onDismissed: () => void;
  onSyncNow?: () => void;
}

export function OnboardingChecklistCard({
  shop,
  apiKey,
  hasCampaigns,
  onDismissed,
  onSyncNow,
}: OnboardingChecklistCardProps) {
  const shopify = useAppBridge();
  const [dismissing, setDismissing] = useState(false);
  const [expanded, setExpanded] = useState(!hasCampaigns);
  const [themeClicked, setThemeClicked] = useState(false);
  const [sidekickCopied, setSidekickCopied] = useState(false);

  const storeHandle = shop.replace(/\.myshopify\.com$/i, "");
  const themeEditorUrl = apiKey
    ? `https://admin.shopify.com/store/${storeHandle}/themes/current/editor?context=apps&activateAppId=${encodeURIComponent(apiKey)}/app-embed`
    : `https://admin.shopify.com/store/${storeHandle}/themes/current/editor?context=apps`;

  const completedCount =
    (themeClicked ? 1 : 0) +
    (hasCampaigns ? 1 : 0) +
    (sidekickCopied ? 1 : 0);

  const handleDismiss = async () => {
    setDismissing(true);
    try {
      await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "dismiss_onboarding" }),
      });
      onDismissed();
    } catch {
      onDismissed();
    } finally {
      setDismissing(false);
    }
  };

  const handleCopyPrompt = () => {
    const prompt =
      "What sales do I have scheduled in OtterWP Sale Scheduler this month, and do any overlap?";
    if (navigator.clipboard) {
      navigator.clipboard.writeText(prompt).catch(() => {});
    }
    setSidekickCopied(true);
    shopify.toast.show(
      "Sidekick prompt copied — paste it into Shopify Sidekick!",
    );
  };

  return (
    <Card padding="300">
      <BlockStack gap="200">
        <InlineStack align="space-between" blockAlign="center" wrap>
          <InlineStack gap="200" blockAlign="center">
            <Text as="h2" variant="headingSm">
              Quick Setup Guide
            </Text>
            <Badge tone={completedCount === 3 ? "success" : "info"}>
              {`${completedCount}/3`}
            </Badge>
          </InlineStack>
          <InlineStack gap="300" blockAlign="center">
            <Button
              variant="plain"
              size="slim"
              onClick={() => setExpanded((prev) => !prev)}
            >
              {expanded ? "Hide steps" : "Show steps"}
            </Button>
            <Button
              variant="plain"
              size="slim"
              loading={dismissing}
              onClick={handleDismiss}
            >
              Dismiss
            </Button>
          </InlineStack>
        </InlineStack>

        {expanded && (
          <InlineGrid columns={{ xs: 1, md: 3 }} gap="200">
            {/* Step 1 */}
            <Box
              padding="200"
              background="bg-surface-secondary"
              borderRadius="200"
            >
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <InlineStack gap="150" blockAlign="center">
                    <Badge tone={themeClicked ? "success" : undefined}>
                      {themeClicked ? "✓" : "1"}
                    </Badge>
                    <Text as="span" variant="bodySm" fontWeight="semibold">
                      Storefront Embed
                    </Text>
                  </InlineStack>
                  <Button
                    size="micro"
                    variant="primary"
                    url={themeEditorUrl}
                    target="_top"
                    onClick={() => setThemeClicked(true)}
                  >
                    Enable Embed
                  </Button>
                </InlineStack>
                <Text as="p" variant="bodySm" tone="subdued">
                  Opens Theme Editor with <strong>Sale Scheduler Core</strong>{" "}
                  toggled on — just click <strong>Save</strong>.
                </Text>
              </BlockStack>
            </Box>

            {/* Step 2 */}
            <Box
              padding="200"
              background="bg-surface-secondary"
              borderRadius="200"
            >
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <InlineStack gap="150" blockAlign="center">
                    <Badge tone={hasCampaigns ? "success" : undefined}>
                      {hasCampaigns ? "✓" : "2"}
                    </Badge>
                    <Text as="span" variant="bodySm" fontWeight="semibold">
                      First Sale
                    </Text>
                  </InlineStack>
                  {hasCampaigns ? (
                    <Badge tone="success">Synced</Badge>
                  ) : onSyncNow ? (
                    <Button size="micro" onClick={onSyncNow}>
                      Import
                    </Button>
                  ) : null}
                </InlineStack>
                <Text as="p" variant="bodySm" tone="subdued">
                  Click any calendar date to schedule or sync Shopify Discounts.
                </Text>
              </BlockStack>
            </Box>

            {/* Step 3 */}
            <Box
              padding="200"
              background="bg-surface-secondary"
              borderRadius="200"
            >
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <InlineStack gap="150" blockAlign="center">
                    <Badge tone={sidekickCopied ? "success" : undefined}>
                      {sidekickCopied ? "✓" : "3"}
                    </Badge>
                    <Text as="span" variant="bodySm" fontWeight="semibold">
                      Shopify Sidekick
                    </Text>
                  </InlineStack>
                  <Button size="micro" onClick={handleCopyPrompt}>
                    {sidekickCopied ? "Copied!" : "Copy Prompt"}
                  </Button>
                </InlineStack>
                <Text as="p" variant="bodySm" tone="subdued">
                  Ask Sidekick to check overlaps, reschedule, or create sales.
                </Text>
              </BlockStack>
            </Box>
          </InlineGrid>
        )}
      </BlockStack>
    </Card>
  );
}
