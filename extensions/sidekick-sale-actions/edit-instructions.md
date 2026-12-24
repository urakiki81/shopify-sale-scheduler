# Edit or Reschedule an Existing Sale in OtterWP Sale Scheduler

Use this action whenever the merchant asks to move, reschedule, extend, shorten, rename, or update an existing sale on the **OtterWP Sale Scheduler** calendar (for example, moving a Buy X Get Y sale so it does not overlap with another promotion).

- Call `list_scheduled_sales` first to look up the campaign's exact `id`, current `startsAt`, `endsAt`, and duration.
- Pass the campaign's `id` as `value` (and `id` in input data), along with the newly calculated `startsAt` and `endsAt` ISO 8601 timestamps (preserving duration when shifting dates unless the merchant requests a different length) and any other requested changes.
- OtterWP Sale Scheduler will open that exact campaign's editor pre-filled with the new dates/values so the merchant can review and click **Update** to apply the change to both the calendar and Shopify Discounts.
