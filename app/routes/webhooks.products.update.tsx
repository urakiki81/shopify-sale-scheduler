import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, payload } = await authenticate.webhook(request);

  try {
    const product = payload as {
      id?: number | string;
      title?: string;
      image?: { src?: string } | null;
      variants?: Array<{
        id?: number | string;
        title?: string;
        sku?: string | null;
      }>;
    };

    if (product?.id && Array.isArray(product.variants) && product.variants.length > 0) {
      const productGid = `gid://shopify/Product/${product.id}`;

      // Fast O(log N) early exit: skip 100-variant updates when product isn't in any sale
      const matchingCount = await prisma.simpleSaleItem.count({
        where: { shop, productId: productGid },
      });
      if (matchingCount === 0) {
        return new Response(null, { status: 200 });
      }

      const ops = product.variants
        .filter((v) => Boolean(v.id))
        .map((v) => {
          const variantGid = `gid://shopify/ProductVariant/${v.id}`;
          return prisma.simpleSaleItem.updateMany({
            where: { shop, productId: productGid, variantId: variantGid },
            data: {
              ...(product.title ? { productTitle: product.title } : {}),
              ...(v.title
                ? { variantTitle: v.title === "Default Title" ? "" : v.title }
                : {}),
              ...(v.sku !== undefined ? { sku: v.sku ?? "" } : {}),
              ...(product.image?.src ? { imageUrl: product.image.src } : {}),
            },
          });
        });

      if (ops.length > 0) {
        await prisma.$transaction(ops);
      }
    }
  } catch (err) {
    console.error(`Error handling products/update for ${shop}:`, err);
  }

  return new Response(null, { status: 200 });
};
