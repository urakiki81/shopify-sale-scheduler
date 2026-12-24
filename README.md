# OtterWP Sale Scheduler for Shopify

A native-first **Shopify App Store** port of the WooCommerce Sale Scheduler plugin — combining interactive calendar scheduling, lossless native compare-at price automation, a unified Shopify Discount Function, OS 2.0 Theme App Extensions, real-time webhook analytics, and a Bring-Your-Own-Key (BYOK) multi-provider AI Sale Assistant.

## Key Features

- **Interactive FullCalendar Workspace** (Embedded in Shopify Admin via App Bridge + Polaris):
  - Click any date to schedule a promotion, drag & resize to adjust dates, and right-click any event or calendar day to Copy ID, Copy/Paste, Duplicate, Pause/Resume, or Delete.
  - Overlap conflict detection ensures scheduled Simple Sales never clobber each other's prices.
- **Native Simple Product Sales (`price` & `compareAtPrice`)**:
  - Uses Shopify's native **Resource Picker** for Products, Variants, and **Collections** (1-click expand).
  - Bulk price updater (% off, fixed $ off, or set exact price).
  - Snapshots original variant prices before activation and restores exact original values when the sale ends, is paused, or is deleted.
- **Unified Native Shopify Discount Function** (`extensions/sale-scheduler-discounts/`):
  - Single native Discount Function handling **BOGO (Buy X Get Y)**, **Bulk / Tiered Volume Discounts**, **Total Spend Discounts**, **Free Gift with Spend**, **Bundle Discounts**, and **Free Shipping Thresholds** across Cart, Checkout, Shop Pay, and POS.
- **Native OS 2.0 Theme App Extensions** (`extensions/sale-scheduler-storefront/`):
  - **App Embed (`Sale Scheduler Core`)**: Zero-latency `$app:sale_scheduler` Shop Metafield reader, automatic Free Gift cart add/remove, and BOGO claim popup modal.
  - **App Block (`Sale Progress Bars`)**: Drag-and-drop Total Spend, Free Gift, and Free Shipping progress bars.
  - **App Block (`Bulk Volume Tier Table`)**: Product-page tiered volume pricing table with Best Value badge.
- **BYOK AI Sale Assistant + Auto Create Sale**:
  - Supports **OpenAI, Google Gemini, Anthropic Claude, xAI (Grok)**, and Custom OpenAI-compatible endpoints.
  - API keys are encrypted at rest per shop using **AES-256-GCM**.
  - Guided rule chips + plain-English campaign planning with 1-click Apply & Sync.
- **Webhook Analytics & App Store Compliance**:
  - Tracks campaign revenue, discounts given, orders, and top products via `orders/paid`, `orders/create`, and `orders/cancelled` webhooks + CSV export.
  - Includes mandatory GDPR compliance webhooks (`customers/data_request`, `customers/redact`, `shop/redact`) and `app/uninstalled` cleanup.

---

## Local Development Setup

1. **Install dependencies & initialize database**
   ```bash
   cd /Users/cyrus/Projects/shopify-sale-scheduler
   npm install
   cp .env.example .env
   npx prisma generate && npx prisma db push
   ```

2. **Connect to your Shopify Partner App**
   ```bash
   shopify app config link
   ```
   Select your Shopify Partner organization and app (or create a new app) and choose a development store.

3. **Run in development mode**
   ```bash
   npm run dev
   ```
   Shopify CLI starts the tunnel, updates `shopify.app.toml` URLs, builds the Discount Function & Theme Extension, and opens the embedded app inside your dev store's Shopify Admin.

4. **Enable Storefront Widgets on your Dev Store**
   - Go to **Online Store → Themes → Customize → App embeds** and toggle on **Sale Scheduler Core**.
   - Add the **Sale Progress Bars** block to your Cart / Announcement section and **Bulk Volume Tier Table** to your Product template.

---

## Deploying to Production & Shopify App Store

1. **Switch Prisma to PostgreSQL**: Update `provider = "postgresql"` in `prisma/schema.prisma` and point `DATABASE_URL` to your managed Postgres instance (Supabase, Neon, Render, Fly.io, AWS RDS).
2. **Set Environment Secrets**:
   - `SHOPIFY_API_KEY`, `SHOPIFY_API_SECRET`, `SHOPIFY_APP_URL`, `DATABASE_URL`
   - `ENCRYPTION_SECRET` (32+ random characters for BYOK AI keys)
   - `CRON_SECRET` (Bearer token for `/api/cron`)
3. **Configure Scheduled Cron**: Call `POST https://your-app-domain.com/api/cron` every 5–15 minutes with header `Authorization: Bearer <CRON_SECRET>` so Simple Sales activate and restore right on schedule.
4. **Deploy Extensions & Config**:
   ```bash
   npm run build
   shopify app deploy
   ```
5. **Configure Shopify Managed Pricing**: In the Shopify Partner Dashboard under **Distribution → Manage listing → Pricing**, configure your subscription plans and free trials natively (no custom billing code required).

---

## Scripts

- `npm run dev` — Start local Shopify dev server & extensions
- `npm run build` — Production React Router SSR + client build
- `npm run typecheck` — Generate route types and run TypeScript check
- `npm test` — Run Vitest unit test suite (conflict detection, crypto, metafield sync, and all 6 Shopify Discount Function engines)
