import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { authenticate } from "../shopify.server";

/**
 * Mandatory Shopify App Store GDPR compliance webhooks:
 * - customers/data_request
 * - customers/redact
 * - shop/redact
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic } = await authenticate.webhook(request);
  console.log(`Received compliance webhook ${topic} for ${shop}`);

  // This app does not store customer PII (names, emails, addresses).
  // On shop/redact (48h after uninstall), purge all shop records cleanly.
  const normalizedTopic = String(topic || "")
    .toUpperCase()
    .replace("/", "_");

  if (normalizedTopic === "SHOP_REDACT") {
    try {
      await prisma.$transaction([
        prisma.orderAttribution.deleteMany({ where: { shop } }),
        prisma.priceSnapshot.deleteMany({ where: { shop } }),
        prisma.simpleSaleItem.deleteMany({ where: { shop } }),
        prisma.campaign.deleteMany({ where: { shop } }),
        prisma.shopSettings.deleteMany({ where: { shop } }),
        prisma.session.deleteMany({ where: { shop } }),
      ]);
    } catch (err) {
      console.error(`Error purging data for ${topic} on ${shop}:`, err);
    }
  }

  return new Response(null, { status: 200 });
};
