import { evaluateDeliveryDiscounts } from "./rules_evaluator";

/**
 * Shopify Discount Function entry point for Free Shipping threshold campaigns.
 */
export function cartDeliveryOptionsDiscountsGenerateRun(input) {
  return evaluateDeliveryDiscounts(input);
}
