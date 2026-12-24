# OtterWP Sale Scheduler Sidekick Tools

Use these tools when a merchant asks about their scheduled sales, upcoming holiday promotions, active discount campaigns, discount amounts, purchase requirements, discount codes, or campaign revenue analytics managed in **OtterWP Sale Scheduler**.

- Call `list_scheduled_sales` to inspect active, upcoming (`scheduled`), paused, or past (`ended`) campaigns, including each campaign's exact `id`, `summary`, `details` (discount amount, minimum spend/quantity, Buy X Get Y quantities, target products), and `startsAt`/`endsAt` schedule, or to check for overlapping dates.
- Call `get_sale_analytics` when the merchant asks about sale revenue, discounts given, order counts, or best-performing promotional products.
- When the merchant asks to **reschedule, move, rename, or update** an existing campaign, first call `list_scheduled_sales` to obtain its `id` and current dates, then invoke the **Edit or Reschedule Sale** (`application/campaign` `edit`) action with the campaign `id` and new `startsAt`/`endsAt` or updated settings.
- When the merchant asks to **create or schedule** a new sale, invoke the **Create Scheduled Sale** (`application/campaign` `create`) action with the suggested `name`, `discountType`, `startsAt`, `endsAt`, and discount terms.
