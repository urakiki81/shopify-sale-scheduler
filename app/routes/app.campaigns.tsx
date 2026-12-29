import { useMemo, useState } from "react";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData, useRevalidator } from "react-router";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Badge,
  BlockStack,
  Button,
  Card,
  DataTable,
  InlineStack,
  Page,
  Select,
  Text,
  TextField,
} from "@shopify/polaris";
import { getShopBillingStatus } from "../lib/billing.server";
import { listCampaigns } from "../lib/campaign-service.server";
import { reconcileShopifyDiscounts } from "../lib/discount-importer.server";
import { downloadAuthenticatedCsv } from "../lib/download-csv.client";
import { DISCOUNT_TYPE_META, type CampaignStatus } from "../lib/types";
import { authenticate } from "../shopify.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const billing = await getShopBillingStatus(session.shop, admin);
  await reconcileShopifyDiscounts(session.shop, admin, {
    canCreateDiscounts: !billing.enforced || billing.hasActivePlan,
  }).catch(() => {});
  const campaigns = await listCampaigns(session.shop);
  return { campaigns };
};

function statusBadge(status: CampaignStatus) {
  switch (status) {
    case "active":
      return <Badge tone="success">Active</Badge>;
    case "scheduled":
      return <Badge tone="info">Scheduled</Badge>;
    case "paused":
      return <Badge tone="warning">Paused</Badge>;
    case "ended":
    default:
      return <Badge>Ended</Badge>;
  }
}

export default function CampaignsPage() {
  const { campaigns } = useLoaderData<typeof loader>();
  const revalidator = useRevalidator();
  const shopify = useAppBridge();

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [typeFilter, setTypeFilter] = useState("all");
  const [busyId, setBusyId] = useState<string | null>(null);

  const filtered = useMemo(() => {
    return campaigns.filter((c) => {
      if (statusFilter !== "all" && c.status !== statusFilter) return false;
      if (typeFilter !== "all" && c.discountType !== typeFilter) return false;
      if (query.trim()) {
        const q = query.trim().toLowerCase();
        return (
          c.name.toLowerCase().includes(q) ||
          c.saleCode.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [campaigns, query, statusFilter, typeFilter]);

  const callIntent = async (
    intent: string,
    campaignId: string,
    successMsg: string,
  ) => {
    setBusyId(campaignId);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent, campaignId }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (data.ok) {
        shopify.toast.show(successMsg);
        revalidator.revalidate();
      } else {
        shopify.toast.show(data.error || "Action failed", { isError: true });
      }
    } finally {
      setBusyId(null);
    }
  };

  const rows = filtered.map((c) => {
    const meta = DISCOUNT_TYPE_META[c.discountType] ?? DISCOUNT_TYPE_META.simple;
    const cfg = (c.config ?? {}) as Record<string, unknown>;
    const codeLabel =
      cfg.discountMethod === "code" && typeof cfg.discountCode === "string" && cfg.discountCode
        ? cfg.discountCode
        : null;
    return [
      <BlockStack key={c.id} gap="050">
        <InlineStack gap="150" blockAlign="center">
          <Text as="span" fontWeight="semibold">
            {c.name}
          </Text>
          {codeLabel && <Badge tone="info">{codeLabel}</Badge>}
          {c.isAiGenerated && <Badge tone="magic">AI</Badge>}
        </InlineStack>
      </BlockStack>,
      <span
        key={`${c.id}-t`}
        style={{
          display: "inline-flex",
          alignItems: "center",
          gap: 6,
          fontSize: 12,
          fontWeight: 500,
        }}
      >
        <span
          style={{
            width: 8,
            height: 8,
            borderRadius: "50%",
            backgroundColor: meta.color,
          }}
        />
        {meta.shortLabel}
      </span>,
      statusBadge(c.status),
      new Date(c.startsAt).toLocaleString(),
      new Date(c.endsAt).toLocaleString(),
      c.items.length > 0 ? `${c.items.length} variants` : "Rule-based",
      <InlineStack key={`${c.id}-act`} gap="150">
        <Button
          size="slim"
          loading={busyId === c.id}
          onClick={() =>
            callIntent("toggle_pause", c.id, "Campaign status updated.")
          }
        >
          {c.status === "paused" ? "Resume" : "Pause"}
        </Button>
        <Button
          size="slim"
          loading={busyId === c.id}
          onClick={() =>
            callIntent("duplicate", c.id, "Campaign duplicated!")
          }
        >
          Duplicate
        </Button>
        <Button
          size="slim"
          tone="critical"
          loading={busyId === c.id}
          onClick={() =>
            callIntent("delete", c.id, "Campaign deleted and prices restored.")
          }
        >
          Delete
        </Button>
      </InlineStack>,
    ];
  });

  return (
    <Page
      title="All Campaigns"
      secondaryActions={[
        {
          content: "Export CSV",
          onAction: async () => {
            try {
              await downloadAuthenticatedCsv(
                "/api/campaigns?format=csv",
                "campaigns-export.csv",
              );
              shopify.toast.show("CSV downloaded!");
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
        <Card>
          <InlineStack gap="300" wrap>
            <div style={{ flex: "1 1 240px" }}>
              <TextField
                label="Search campaigns"
                labelHidden
                placeholder="Search by name or sale code…"
                value={query}
                onChange={setQuery}
                autoComplete="off"
              />
            </div>
            <div style={{ width: 170 }}>
              <Select
                label="Status"
                labelHidden
                options={[
                  { label: "All Statuses", value: "all" },
                  { label: "Active", value: "active" },
                  { label: "Scheduled", value: "scheduled" },
                  { label: "Paused", value: "paused" },
                  { label: "Ended", value: "ended" },
                ]}
                value={statusFilter}
                onChange={setStatusFilter}
              />
            </div>
            <div style={{ width: 200 }}>
              <Select
                label="Type"
                labelHidden
                options={[
                  { label: "All Discount Types", value: "all" },
                  ...Object.entries(DISCOUNT_TYPE_META).map(([k, v]) => ({
                    label: v.label,
                    value: k,
                  })),
                ]}
                value={typeFilter}
                onChange={setTypeFilter}
              />
            </div>
          </InlineStack>
        </Card>

        <Card padding="0">
          {rows.length === 0 ? (
            <div style={{ padding: 32, textAlign: "center" }}>
              <Text as="p" tone="subdued">
                No campaigns match your filters. Create one from the Calendar or
                ask Shopify Sidekick!
              </Text>
            </div>
          ) : (
            <DataTable
              columnContentTypes={[
                "text",
                "text",
                "text",
                "text",
                "text",
                "text",
                "text",
              ]}
              headings={[
                "Campaign",
                "Type",
                "Status",
                "Starts",
                "Ends",
                "Scope",
                "Actions",
              ]}
              rows={rows}
            />
          )}
        </Card>
      </BlockStack>
    </Page>
  );
}
