import type { ActionFunctionArgs } from "react-router";
import prisma from "../db.server";
import { importShopifyDiscountById } from "../lib/discount-importer.server";
import { syncShopMetafieldsAndDiscountFunction } from "../lib/metafield-sync.server";
import { restoreSimpleSaleCampaign } from "../lib/price-scheduler.server";
import { authenticate } from "../shopify.server";

/**
 * Full two-way sync webhook for Shopify native Discounts
 * (`discounts/create`, `discounts/update`, `discounts/delete`).
 *
 * Whenever a merchant or Shopify Sidekick creates, edits, or deletes a discount
 * directly inside Shopify Admin -> Discounts (or via Sidekick's Store Changes card),
 * the OtterWP calendar & Sidekick summary stay 100% synced in real time.
 */
export const action = async ({ request }: ActionFunctionArgs) => {
  const { topic, shop, payload, admin } = await authenticate.webhook(request);

  try {
    const data = payload as {
      admin_graphql_api_id?: string;
    };
    const discountGid = data?.admin_graphql_api_id;
    if (!discountGid) {
      return new Response();
    }

    const normalizedTopic = String(topic || "")
      .toUpperCase()
      .replace("/", "_");

    if (normalizedTopic === "DISCOUNTS_DELETE") {
      const campaign = await prisma.campaign.findFirst({
        where: { shop, shopifyDiscountId: discountGid },
      });
      if (!campaign) return new Response();

      // Guard against rapid OtterWP edit-recreate race conditions
      if (Date.now() - campaign.updatedAt.getTime() < 5000) {
        return new Response();
      }
      if (admin) {
        await restoreSimpleSaleCampaign(shop, campaign.id, admin).catch(
          () => {},
        );
      }
      await prisma.campaign.delete({ where: { id: campaign.id } });
      if (admin) {
        await syncShopMetafieldsAndDiscountFunction(shop, admin).catch(
          () => {},
        );
      }
      return new Response();
    }

    if (
      (normalizedTopic === "DISCOUNTS_CREATE" ||
        normalizedTopic === "DISCOUNTS_UPDATE") &&
      admin
    ) {
      await importShopifyDiscountById(shop, admin, discountGid);
    }
  } catch (err) {
    console.error(
      `[webhooks/discounts] Error handling ${topic} for ${shop}:`,
      err,
    );
  }

  return new Response();
};
