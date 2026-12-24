import type { ActionFunctionArgs } from "react-router";
import {
  markOrderCancelled,
  recordOrderAttribution,
  type ShopifyOrderWebhookPayload,
} from "../lib/analytics.server";
import { authenticate } from "../shopify.server";

export const action = async ({ request }: ActionFunctionArgs) => {
  const { shop, topic, payload } = await authenticate.webhook(request);
  const orderPayload = payload as ShopifyOrderWebhookPayload | null;

  if (!orderPayload || (!orderPayload.id && !orderPayload.admin_graphql_api_id)) {
    return new Response(null, { status: 200 });
  }

  const normalizedTopic = String(topic || "")
    .toUpperCase()
    .replace("/", "_");

  try {
    if (normalizedTopic === "ORDERS_CANCELLED") {
      await markOrderCancelled(shop, orderPayload.id);
    } else {
      await recordOrderAttribution(shop, orderPayload);
    }
  } catch (err) {
    console.error(`Error processing ${topic} for ${shop}:`, err);
  }

  return new Response(null, { status: 200 });
};
