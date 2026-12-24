import { evaluateCartLineAndOrderDiscounts } from "./rules_evaluator";

/**
 * Shopify Discount Function entry point for product and order discounts
 * (BOGO, Bulk/Tiered, Total Spend, Free Gift, and Bundle promotions).
 */
export function cartLinesDiscountsGenerateRun(input) {
  return evaluateCartLineAndOrderDiscounts(input);
}
