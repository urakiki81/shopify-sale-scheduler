# Create Scheduled Sale in OtterWP Sale Scheduler

Use this action when the merchant asks to create, schedule, or set up a new sale, promotion, or discount on the **OtterWP Sale Scheduler** calendar.

- Always call `list_scheduled_sales` first if the merchant wants to avoid overlapping with existing promotions.
- Pass `name`, `discountType`, `startsAt`, `endsAt`, `discountMethod` (`automatic` or `code`), `discountCode` (if `code`), and any discount amount or purchase requirements mentioned by the merchant.
- Map sale types cleanly:
  - Product discounts → `simple`
  - Order-level / total spend discounts → `total_spend`
  - Buy X Get Y / BOGO → `buy_x_for_y_discount`
  - Free shipping → `free_shipping`
  - Volume / tiered quantity discounts → `bulk_discount`
  - Free gift with purchase → `free_products`
- OtterWP Sale Scheduler will open the sale editor pre-filled with your suggested settings so the merchant can review (and pick products if needed) and click **Save** to sync it to both the calendar and Shopify Discounts.
