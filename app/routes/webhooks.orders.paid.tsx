import type { ActionFunctionArgs } from "react-router";
import {
  markOrderCancelled,
  recordOrderAttribution,
  type ShopifyOrderWebhookPayload,
} from "../lib/analytics.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const orderPayload = payload as ShopifyOrderWebhookPayload;

  try {
    if (topic === "ORDERS_CANCELLED" || topic === "orders/cancelled") {
      await markOrderCancelled(shop, orderPayload.id);
    } else {
      await recordOrderAttribution(shop, orderPayload);
    }
  } catch (err) {
    console.error(`Error processing ${topic} for ${shop}:`, err);
  }

  return new Response();
};
