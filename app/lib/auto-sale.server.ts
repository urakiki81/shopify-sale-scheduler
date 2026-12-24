import prisma from "../db.server";
import { saveCampaign } from "./campaign-service.server";
import type { AdminGraphQLClient } from "./metafield-sync.server";
import type { SimpleSaleItemInput } from "./types";
import { calculateBulkSalePrice, findSimpleSaleConflicts } from "./validation.server";

const AUTO_SALE_PRODUCTS_QUERY = `#graphql
  query AutoSaleCatalog {
    products(first: 100, query: "status:active") {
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
        variants(first: 20) {
          nodes {
            id
            title
            sku
            price
            inventoryQuantity
            availableForSale
          }
        }
      }
    }
  }
`;

export interface AutoSaleOptions {
  startsAt?: string;
  durationDays?: number;
  maxProducts?: number;
  minDiscountPercent?: number;
  maxDiscountPercent?: number;
}

/**
 * Mirrors WooCommerce's `WSS_AI_Sale::create_sale()`:
 * Analyzes catalog inventory, recent attribution history, and overlapping calendar conflicts
 * to automatically create a smart scheduled sale.
 */
export async function generateAutoSale(
  shop: string,
  admin: AdminGraphQLClient,
  options: AutoSaleOptions = {},
) {
  const start = options.startsAt
    ? new Date(options.startsAt)
    : new Date(Date.now() + 24 * 3600_000);
  const durationDays = Math.min(30, Math.max(1, options.durationDays ?? 7));
  const end = new Date(start.getTime() + durationDays * 24 * 3600_000);
  const maxProducts = Math.min(50, Math.max(1, options.maxProducts ?? 12));
  const minPct = Math.max(5, options.minDiscountPercent ?? 10);
  const maxPct = Math.min(70, options.maxDiscountPercent ?? 25);

  // 1. Fetch active products & variants from Shopify
  const res = await admin.graphql(AUTO_SALE_PRODUCTS_QUERY);
  const json = (await res.json()) as {
    data?: {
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
              inventoryQuantity: number | null;
              availableForSale: boolean;
            }>;
          };
        }>;
      };
    };
  };

  const products = json.data?.products?.nodes ?? [];

  // 2. Load existing simple/auto sales to exclude conflicting variants
  const existingSales = await prisma.campaign.findMany({
    where: {
      shop,
      discountType: { in: ["simple", "ai_create_sale"] },
    },
    include: { items: { select: { variantId: true } } },
  });

  // 3. Check recent order attributions to prioritize slow-moving / high-stock items
  const recentAttributions = await prisma.orderAttribution.findMany({
    where: {
      shop,
      cancelled: false,
      orderCreatedAt: { gte: new Date(Date.now() - 30 * 24 * 3600_000) },
    },
  });

  const soldQtyByVariant = new Map<string, number>();
  for (const attr of recentAttributions) {
    try {
      const parsed = JSON.parse(attr.productsJson || "[]") as Array<{
        variantId?: string;
        quantity?: number;
      }>;
      for (const p of parsed) {
        if (p.variantId) {
          soldQtyByVariant.set(
            p.variantId,
            (soldQtyByVariant.get(p.variantId) ?? 0) + (p.quantity ?? 1),
          );
        }
      }
    } catch {
      // ignore malformed JSON
    }
  }

  // 4. Score eligible variants
  const candidates: Array<{
    item: SimpleSaleItemInput;
    score: number;
    discountPct: number;
  }> = [];

  for (const product of products) {
    const imageUrl = product.featuredMedia?.preview?.image?.url ?? "";
    for (const v of product.variants.nodes) {
      const regularPrice = parseFloat(v.price);
      if (!v.availableForSale || Number.isNaN(regularPrice) || regularPrice <= 0) {
        continue;
      }

      const conflicts = findSimpleSaleConflicts(
        { startsAt: start, endsAt: end },
        [v.id],
        existingSales,
      );
      if (conflicts.length > 0) continue;

      const stock = Math.max(0, v.inventoryQuantity ?? 10);
      const recentSold = soldQtyByVariant.get(v.id) ?? 0;

      // Higher stock + lower recent velocity = higher priority & slightly deeper discount
      const score = stock * 1.5 - recentSold * 3 + Math.min(20, regularPrice / 10);
      const ratio = Math.min(1, Math.max(0, stock / 100));
      const discountPct = Math.round(minPct + ratio * (maxPct - minPct));
      const salePrice = calculateBulkSalePrice(
        regularPrice,
        "percentage",
        discountPct,
      );

      if (salePrice < regularPrice) {
        candidates.push({
          score,
          discountPct,
          item: {
            productId: product.id,
            variantId: v.id,
            productTitle: product.title,
            variantTitle: v.title === "Default Title" ? "" : v.title,
            sku: v.sku ?? "",
            imageUrl,
            regularPrice,
            salePrice,
          },
        });
      }
    }
  }

  if (candidates.length === 0) {
    return {
      ok: false as const,
      error:
        "No eligible non-conflicting in-stock variants found for the selected date window.",
    };
  }

  candidates.sort((a, b) => b.score - a.score);
  const selected = candidates.slice(0, maxProducts);
  const avgDiscount = Math.round(
    selected.reduce((acc, s) => acc + s.discountPct, 0) / selected.length,
  );

  const labelDate = start.toISOString().slice(0, 10);
  return saveCampaign(
    shop,
    {
      name: `Auto Sale (${labelDate} · ~${avgDiscount}% off)`,
      discountType: "ai_create_sale",
      startsAt: start.toISOString(),
      endsAt: end.toISOString(),
      isAiGenerated: true,
      config: {
        strategy: "inventory_velocity",
        avgDiscountPercent: avgDiscount,
      },
      items: selected.map((s) => s.item),
    },
    admin,
  );
}
