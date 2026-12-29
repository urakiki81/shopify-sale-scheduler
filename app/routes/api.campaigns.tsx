import type { ActionFunctionArgs, LoaderFunctionArgs } from "react-router";
import prisma from "../db.server";
import {
  exportCampaignsCsv,
  getCampaignAnalytics,
} from "../lib/analytics.server";
import { generateAutoSale } from "../lib/auto-sale.server";
import { getShopBillingStatus } from "../lib/billing.server";
import {
  deleteCampaign,
  duplicateCampaign,
  listCampaigns,
  saveCampaign,
  updateCampaignDates,
  type SaveCampaignInput,
} from "../lib/campaign-service.server";
import { reconcileShopifyDiscounts } from "../lib/discount-importer.server";
import { syncShopMetafieldsAndDiscountFunction } from "../lib/metafield-sync.server";
import { setShopifyDiscountPaused } from "../lib/native-discounts.server";
import {
  reconcileShopSales,
  restoreSimpleSaleCampaign,
} from "../lib/price-scheduler.server";
import type { SimpleSaleItemInput } from "../lib/types";
import { authenticate } from "../shopify.server";

const RESOLVE_PRODUCT_COLLECTIONS_QUERY = `#graphql
  query ResolveProductCollections($ids: [ID!]!) {
    nodes(ids: $ids) {
      ... on Product {
        id
        collections(first: 1) {
          nodes {
            id
            title
          }
        }
      }
    }
  }
`;

const EXPAND_COLLECTION_QUERY = `#graphql
  query ExpandCollectionVariants($id: ID!) {
    collection(id: $id) {
      id
      title
      products(first: 100) {
        nodes {
          id
          title
          featuredMedia {
            preview {
              image {
                url
              }
            }
          }
          variants(first: 30) {
            nodes {
              id
              title
              sku
              price
            }
          }
        }
      }
    }
  }
`;

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const format = url.searchParams.get("format");

  if (url.searchParams.get("analytics") === "1") {
    const campaignId = url.searchParams.get("campaignId") || "";
    if (!campaignId) {
      return Response.json(
        { ok: false, error: "campaignId is required." },
        { status: 400 },
      );
    }
    const analytics = await getCampaignAnalytics(
      session.shop,
      campaignId,
      admin,
    );
    if (!analytics) {
      return Response.json(
        { ok: false, error: "Campaign not found." },
        { status: 404 },
      );
    }
    return Response.json(
      { ok: true, analytics },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  if (url.searchParams.get("check") === "1") {
    const agg = await prisma.campaign.aggregate({
      where: { shop: session.shop },
      _count: { _all: true },
      _max: { updatedAt: true },
    });
    const version = `${agg._count._all}:${agg._max.updatedAt?.getTime() ?? 0}`;
    return Response.json(
      { ok: true, version },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  if (format === "csv") {
    const campaignId = url.searchParams.get("campaignId") || undefined;
    const csv = await exportCampaignsCsv(session.shop, campaignId);
    return new Response(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="sale-scheduler-export.csv"`,
      },
    });
  }

  const campaigns = await listCampaigns(session.shop);
  return Response.json({ ok: true, campaigns });
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { session, admin } = await authenticate.admin(request);
  const shop = session.shop;

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ ok: false, error: "Invalid JSON body." }, { status: 400 });
  }

  const intent = String(body.intent ?? "");

  // Enforce Shopify Managed Pricing on mutating API calls when ENFORCE_BILLING=true
  // (always allow restore_all_prices so merchants can safely revert catalog prices).
  if (
    process.env.ENFORCE_BILLING === "true" &&
    intent !== "restore_all_prices"
  ) {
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

  try {

  if (intent === "save") {
    const input = body.campaign as SaveCampaignInput;
    const result = await saveCampaign(shop, input, admin);
    return Response.json(result, { status: result.ok ? 200 : 400 });
  }

  if (intent === "update_dates") {
    const campaignId = String(body.campaignId ?? "");
    const startsAt = String(body.startsAt ?? "");
    const endsAt = String(body.endsAt ?? "");
    const result = await updateCampaignDates(
      shop,
      campaignId,
      startsAt,
      endsAt,
      admin,
    );
    return Response.json(result, { status: result.ok ? 200 : 400 });
  }

  if (intent === "duplicate") {
    const campaignId = String(body.campaignId ?? "");
    const targetStartIso = body.targetStartIso
      ? String(body.targetStartIso)
      : undefined;
    const result = await duplicateCampaign(
      shop,
      campaignId,
      targetStartIso,
      admin,
    );
    return Response.json(result, { status: result.ok ? 200 : 400 });
  }

  if (intent === "delete") {
    const campaignId = String(body.campaignId ?? "");
    const result = await deleteCampaign(shop, campaignId, admin);
    return Response.json(result, { status: result.ok ? 200 : 400 });
  }

  if (intent === "toggle_pause") {
    const campaignId = String(body.campaignId ?? "");
    const existing = await prisma.campaign.findFirst({
      where: { id: campaignId, shop },
    });
    if (!existing) {
      return Response.json({ ok: false, error: "Campaign not found." }, { status: 404 });
    }
    const nextPaused = existing.status !== "paused";
    if (existing.shopifyDiscountId) {
      await setShopifyDiscountPaused(admin, existing.shopifyDiscountId, nextPaused);
    }
    if (nextPaused && existing.priceApplied) {
      await restoreSimpleSaleCampaign(shop, existing.id, admin, "paused");
    } else {
      await prisma.campaign.update({
        where: { id: existing.id },
        data: { status: nextPaused ? "paused" : "scheduled" },
      });
    }
    const summary = await reconcileShopSales(shop, admin);
    const campaigns = await listCampaigns(shop);
    return Response.json({ ok: true, campaigns, summary });
  }

  if (intent === "auto_create") {
    const result = await generateAutoSale(shop, admin, {
      startsAt: body.startsAt ? String(body.startsAt) : undefined,
      durationDays: body.durationDays ? Number(body.durationDays) : 7,
      maxProducts: body.maxProducts ? Number(body.maxProducts) : 12,
      minDiscountPercent: body.minDiscountPercent
        ? Number(body.minDiscountPercent)
        : 10,
      maxDiscountPercent: body.maxDiscountPercent
        ? Number(body.maxDiscountPercent)
        : 25,
    });
    return Response.json(result, { status: result.ok ? 200 : 400 });
  }

  if (intent === "sync_now") {
    const reconciled = await reconcileShopifyDiscounts(shop, admin, {
      canCreateDiscounts: true,
    }).catch(() => ({
      verifiedCount: 0,
      recreatedCount: 0,
      unlinkedCount: 0,
      deletedCount: 0,
      importedCount: 0,
    }));
    const summary = await reconcileShopSales(shop, admin);
    const campaigns = await listCampaigns(shop);
    return Response.json({
      ok: true,
      importedCount: reconciled.importedCount,
      reconciled,
      summary,
      campaigns,
    });
  }

  if (intent === "dismiss_onboarding") {
    await prisma.shopSettings.upsert({
      where: { shop },
      create: { shop, onboardingDismissed: true },
      update: { onboardingDismissed: true },
    });
    return Response.json({ ok: true });
  }

  if (intent === "sync_metafields") {
    const res = await syncShopMetafieldsAndDiscountFunction(shop, admin);
    return Response.json({ ok: true, ...res });
  }

  if (intent === "restore_all_prices") {
    const applied = await prisma.campaign.findMany({
      where: { shop, priceApplied: true },
    });
    let restoredVariants = 0;
    const errors: string[] = [];
    for (const c of applied) {
      const res = await restoreSimpleSaleCampaign(shop, c.id, admin, "paused");
      restoredVariants += res.restoredCount;
      errors.push(...res.errors);
    }
    return Response.json({
      ok: true,
      restoredCampaigns: applied.length,
      restoredVariants,
      errors,
    });
  }

  if (intent === "resolve_product_collections") {
    const productIds = Array.isArray(body.productIds)
      ? Array.from(new Set(body.productIds.map(String))).slice(0, 100)
      : [];
    const map: Record<string, { collectionId: string; collectionTitle: string }> =
      {};

    if (productIds.length > 0) {
      const res = await admin.graphql(RESOLVE_PRODUCT_COLLECTIONS_QUERY, {
        variables: { ids: productIds },
      });
      const json = (await res.json()) as {
        data?: {
          nodes?: Array<{
            id?: string;
            collections?: { nodes?: Array<{ id: string; title: string }> };
          } | null>;
        };
      };

      for (const node of json.data?.nodes ?? []) {
        const firstCol = node?.collections?.nodes?.[0];
        if (node?.id && firstCol) {
          map[node.id] = {
            collectionId: firstCol.id,
            collectionTitle: firstCol.title,
          };
        }
      }
    }

    return Response.json({ ok: true, collectionsByProduct: map });
  }

  if (intent === "expand_collections") {
    const collectionIds = Array.isArray(body.collectionIds)
      ? body.collectionIds.map(String)
      : [];
    const items: SimpleSaleItemInput[] = [];
    const seen = new Set<string>();

    for (const cid of collectionIds) {
      const res = await admin.graphql(EXPAND_COLLECTION_QUERY, {
        variables: { id: cid },
      });
      const json = (await res.json()) as {
        data?: {
          collection?: {
            title?: string;
            products?: {
              nodes: Array<{
                id: string;
                title: string;
                featuredMedia?: { preview?: { image?: { url?: string } } } | null;
                variants: {
                  nodes: Array<{
                    id: string;
                    title: string;
                    sku: string | null;
                    price: string;
                  }>;
                };
              }>;
            };
          };
        };
      };

      const collectionTitle = json.data?.collection?.title ?? "";
      for (const product of json.data?.collection?.products?.nodes ?? []) {
        const imageUrl = product.featuredMedia?.preview?.image?.url ?? "";
        for (const v of product.variants.nodes) {
          if (seen.has(v.id)) continue;
          seen.add(v.id);
          const reg = parseFloat(v.price || "0");
          items.push({
            productId: product.id,
            variantId: v.id,
            productTitle: product.title,
            variantTitle: v.title === "Default Title" ? "" : v.title,
            sku: v.sku ?? "",
            imageUrl,
            regularPrice: reg,
            salePrice: reg,
            collectionId: cid,
            collectionTitle,
          });
        }
      }
    }

    return Response.json({ ok: true, items });
  }

  return Response.json({ ok: false, error: `Unknown intent: ${intent}` }, { status: 400 });
  } catch (err) {
    console.error(`[api.campaigns] intent=${intent} error:`, err);
    const message =
      err instanceof Error ? err.message : "Unexpected server error while saving campaign.";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
};
