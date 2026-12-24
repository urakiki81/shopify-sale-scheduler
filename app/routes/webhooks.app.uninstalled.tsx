import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received ${topic} webhook for ${shop}`);

  // Idempotent cleanup: Shopify may deliver app/uninstalled more than once.
  try {
    await prisma.$transaction([
      prisma.session.deleteMany({ where: { shop } }),
      prisma.campaign.updateMany({
        where: { shop, priceApplied: true },
        data: { priceApplied: false, status: "paused" },
      }),
      prisma.shopSettings.updateMany({
        where: { shop },
        data: { shopifyDiscountId: null },
      }),
    ]);
  } catch (err) {
    console.error(`Error cleaning up ${topic} for ${shop}:`, err);
  }

  return new Response(null, { status: 200 });
};
