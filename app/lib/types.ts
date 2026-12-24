export type DiscountType =
  | "simple"
  | "buy_x_for_y_discount"
  | "bulk_discount"
  | "total_spend"
  | "free_products"
  | "free_shipping"
  | "bundle"
  | "ai_create_sale";

export type CampaignStatus = "scheduled" | "active" | "ended" | "paused";

export type AiProvider = "openai" | "gemini" | "anthropic" | "xai" | "custom";

export interface SimpleSaleItemInput {
  productId: string;
  variantId: string;
  productTitle: string;
  variantTitle?: string;
  sku?: string;
  imageUrl?: string;
  regularPrice: number;
  salePrice: number;
  collectionId?: string | null;
  collectionTitle?: string;
}

export interface BogoItemTarget {
  type: "product" | "variant" | "collection";
  id: string;
  variantId?: string;
  variantIds?: string[];
  totalVariantsCount?: number;
  title: string;
  imageUrl?: string;
  qty: number;
}

export type DiscountMethod = "automatic" | "code";

export interface SidekickPrefill {
  action: "create" | "edit";
  campaignId?: string;
  name?: string;
  discountType?: DiscountType;
  startsAt?: string;
  endsAt?: string;
  discountMethod?: DiscountMethod;
  discountCode?: string;
  discountMode?: "percentage" | "fixed";
  discountValue?: number;
  minSubtotal?: number;
  minQuantity?: number;
  buyQuantity?: number;
  getQuantity?: number;
  bogoEffectType?: "free" | "percentage" | "amount";
}

export interface DiscountMethodFields {
  discountMethod?: DiscountMethod;
  discountCode?: string;
  usageLimit?: number | null;
  appliesOncePerCustomer?: boolean;
}

export interface BogoConfig extends DiscountMethodFields {
  buyConditionType?: "quantity" | "amount";
  buyQuantity?: number;
  buyAmount?: number;
  buyTargetMode?: "products" | "collections";
  buyItems: BogoItemTarget[];
  getQuantity?: number;
  getTargetMode?: "products" | "collections";
  getItems: BogoItemTarget[];
  discountEffectType?: "free" | "percentage" | "amount";
  discountPercentage: number; // 1 - 100 (100 = Free)
  discountAmountOff?: number; // Fixed amount off each reward unit
  usesPerOrderLimit?: number | null;
  appliesOnOneTimePurchase?: boolean;
  appliesOnSubscription?: boolean;
  notice?: string;
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
  combinesWithShippingDiscounts?: boolean;
}

export interface BulkTier {
  minQty: number;
  discount: number; // percentage 0.01 - 100
}

export interface BulkDiscountConfig {
  targets: Array<{
    type: "product" | "variant" | "collection";
    id: string;
    title: string;
    imageUrl?: string;
  }>;
  tiers: BulkTier[];
  appliesTo: "qualifying" | "all";
  excludedProductIds: string[];
  excludedCollectionIds: string[];
  notice?: string;
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
  combinesWithShippingDiscounts?: boolean;
}

export interface TotalSpendConfig {
  minRequirementType?: "none" | "subtotal" | "quantity";
  threshold: number;
  minQuantity?: number;
  discountAmount: number;
  amountType: "percentage" | "fixed";
  appliesOnOneTimePurchase?: boolean;
  appliesOnSubscription?: boolean;
  excludedProductIds?: string[];
  excludedCollectionIds?: string[];
  notice?: string;
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
  combinesWithShippingDiscounts?: boolean;
}

export interface FreeProductConfig {
  threshold: number;
  giftProductId: string;
  giftVariantId: string;
  giftTitle: string;
  giftImageUrl?: string;
  autoAddToCart: boolean;
  excludedProductIds: string[];
  excludedCollectionIds: string[];
  notice?: string;
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
  combinesWithShippingDiscounts?: boolean;
}

export interface FreeShippingConfig {
  destinationType?: "all" | "countries";
  countryCodes?: string[];
  hasMaxShippingPrice?: boolean;
  maximumShippingPrice?: number | null;
  minRequirementType?: "none" | "subtotal" | "quantity";
  threshold: number;
  minQuantity?: number;
  appliesOnOneTimePurchase?: boolean;
  appliesOnSubscription?: boolean;
  excludedProductIds?: string[];
  excludedCollectionIds?: string[];
  notice?: string;
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
}

export interface BundleItemTarget {
  productId: string;
  variantId?: string;
  title: string;
  imageUrl?: string;
  qty: number;
  regularPrice?: number;
}

export interface BundleConfig {
  items: BundleItemTarget[];
  pricingMode: "percentage" | "fixed_price" | "fixed_off";
  discountValue: number; // % off, total bundle fixed price, or fixed $ off
  notice?: string;
  combinesWithProductDiscounts?: boolean;
  combinesWithOrderDiscounts?: boolean;
  combinesWithShippingDiscounts?: boolean;
}

export type CampaignConfig =
  | Record<string, unknown>
  | BogoConfig
  | BulkDiscountConfig
  | TotalSpendConfig
  | FreeProductConfig
  | FreeShippingConfig
  | BundleConfig;

export interface CampaignDTO {
  id: string;
  shop: string;
  saleCode: string;
  name: string;
  discountType: DiscountType;
  status: CampaignStatus;
  startsAt: string;
  endsAt: string;
  config: CampaignConfig;
  priceApplied: boolean;
  shopifyDiscountId?: string | null;
  shopifyDiscountKind?: string | null;
  isAiGenerated: boolean;
  items: SimpleSaleItemInput[];
  createdAt: string;
  updatedAt: string;
}

export interface DisplaySettings {
  // Total Spend Progress Bar
  totalSpendBgColor: string;
  totalSpendTextColor: string;
  totalSpendPriceColor: string;
  totalSpendProgressColor: string;
  totalSpendProgressBgColor: string;
  totalSpendCustomHtml: string;
  totalSpendQualifiedMessage: string;
  totalSpendShowProgressBar: boolean;
  totalSpendExclusionMessage: string;

  // Free Gift Progress Bar
  freeProductBgColor: string;
  freeProductTextColor: string;
  freeProductPriceColor: string;
  freeProductProgressColor: string;
  freeProductProgressBgColor: string;
  freeProductCustomHtml: string;
  freeProductQualifiedMessage: string;
  freeProductShowProgressBar: boolean;
  freeProductExclusionMessage: string;

  // Free Shipping Progress Bar
  freeShippingBgColor: string;
  freeShippingTextColor: string;
  freeShippingProgressColor: string;
  freeShippingProgressBgColor: string;
  freeShippingCustomHtml: string;
  freeShippingQualifiedMessage: string;
  freeShippingShowProgressBar: boolean;

  // BOGO Badges & Modal
  bogoShopBadgeBuyText: string;
  bogoShopBadgeGetText: string;
  bogoProductBadgeBuyText: string;
  bogoProductBadgeGetText: string;
  bogoBadgeBgColor: string;
  bogoBadgeTextColor: string;
  bogoModalEnabled: boolean;
  bogoModalTitle: string;

  // Calendar UI
  showRetailHolidays: boolean;

  // Auto-Synced Storefront Announcement Bar
  announcementBarEnabled: boolean;
  announcementBarBgColor: string;
  announcementBarTextColor: string;
  announcementBarAccentColor: string;
  announcementBarTemplate: string;
  announcementBarDismissible: boolean;

  // Storefront Live Sale Badges & Price Preview (for Native Automatic Discounts)
  storefrontShowSaleBadges: boolean;
  storefrontShowSalePrices: boolean;
  saleBadgeBgColor: string;
  saleBadgeTextColor: string;
  salePriceColor: string;

  // Product Page Countdown Timer
  countdownEnabled: boolean;
  countdownLabel: string;
  countdownBgColor: string;
  countdownTextColor: string;
  countdownAccentColor: string;

  // Bulk / Tiered Table & Chips
  bulkDiscountDisplayStyle: "table" | "badges" | "none";
  bulkDiscountTitle: string;
  bulkDiscountBadgeText: string;
  bulkDiscountBestValueText: string;
  bulkAccentColor: string;
  bulkBgColor: string;
  bulkTextColor: string;
  bulkBorderColor: string;
  bulkHighlightTextColor: string;
  bulkShowQuickAddButton: boolean;
}

export const DEFAULT_DISPLAY_SETTINGS: DisplaySettings = {
  totalSpendBgColor: "#ffffff",
  totalSpendTextColor: "#1f2937",
  totalSpendPriceColor: "#0073aa",
  totalSpendProgressColor: "#16a34a",
  totalSpendProgressBgColor: "#e5e7eb",
  totalSpendCustomHtml:
    "Spend {amount_left} more to unlock {total_spent_discount} off!",
  totalSpendQualifiedMessage:
    "Congratulations! You've unlocked {total_spent_discount} off your order!",
  totalSpendShowProgressBar: true,
  totalSpendExclusionMessage: "Excluded from spend threshold promotions",

  freeProductBgColor: "#ffffff",
  freeProductTextColor: "#1f2937",
  freeProductPriceColor: "#0073aa",
  freeProductProgressColor: "#16a34a",
  freeProductProgressBgColor: "#e5e7eb",
  freeProductCustomHtml:
    "Spend {amount_left} more to get a FREE {free_product}!",
  freeProductQualifiedMessage:
    "Congratulations! Your FREE {free_product} is unlocked!",
  freeProductShowProgressBar: true,
  freeProductExclusionMessage: "Excluded from free gift promotions",

  freeShippingBgColor: "#ffffff",
  freeShippingTextColor: "#1f2937",
  freeShippingProgressColor: "#2563eb",
  freeShippingProgressBgColor: "#e5e7eb",
  freeShippingCustomHtml: "Add {amount_left} more for FREE shipping!",
  freeShippingQualifiedMessage: "You've unlocked FREE shipping!",
  freeShippingShowProgressBar: true,

  bogoShopBadgeBuyText: "BOGO Deal",
  bogoShopBadgeGetText: "BOGO Reward",
  bogoProductBadgeBuyText: "Buy to unlock BOGO deal!",
  bogoProductBadgeGetText: "Eligible for BOGO discount!",
  bogoBadgeBgColor: "#dc2626",
  bogoBadgeTextColor: "#ffffff",
  bogoModalEnabled: true,
  bogoModalTitle: "Claim Your BOGO Deal!",

  showRetailHolidays: true,

  announcementBarEnabled: true,
  announcementBarBgColor: "#111827",
  announcementBarTextColor: "#ffffff",
  announcementBarAccentColor: "#f59e0b",
  announcementBarTemplate: "{campaign_name} — {offer_summary} · Ends in {countdown}",
  announcementBarDismissible: true,

  storefrontShowSaleBadges: true,
  storefrontShowSalePrices: true,
  saleBadgeBgColor: "#dc2626",
  saleBadgeTextColor: "#ffffff",
  salePriceColor: "#dc2626",

  countdownEnabled: true,
  countdownLabel: "Sale ends in",
  countdownBgColor: "#fef2f2",
  countdownTextColor: "#991b1b",
  countdownAccentColor: "#dc2626",

  bulkDiscountDisplayStyle: "table",
  bulkDiscountTitle: "Buy More, Save More",
  bulkDiscountBadgeText: "Volume Discount",
  bulkDiscountBestValueText: "Best Value",
  bulkAccentColor: "#008060",
  bulkBgColor: "#ffffff",
  bulkTextColor: "#1f2937",
  bulkBorderColor: "#e5e7eb",
  bulkHighlightTextColor: "#ffffff",
  bulkShowQuickAddButton: true,
};

export const DISCOUNT_TYPE_META: Record<
  DiscountType,
  { label: string; shortLabel: string; color: string; description: string }
> = {
  simple: {
    label: "Amount Off Products",
    shortLabel: "Amount Off Products",
    color: "#2563eb",
    description:
      "Native Shopify Amount off products automatic discount (or optional strike-through compare-at catalog sale prices).",
  },
  buy_x_for_y_discount: {
    label: "BOGO / Buy X Get Y",
    shortLabel: "BOGO",
    color: "#dc2626",
    description:
      "Reward shoppers with a free or discounted item when they buy qualifying products or collections.",
  },
  bulk_discount: {
    label: "Bulk / Tiered Discount",
    shortLabel: "Bulk Tiers",
    color: "#7c3aed",
    description:
      "Volume pricing tiers (e.g. Buy 5 get 5% off, Buy 10 get 10% off) with storefront tier tables.",
  },
  total_spend: {
    label: "Amount Off Order (Total Spend)",
    shortLabel: "Amount Off Order",
    color: "#059669",
    description:
      "Native Shopify Amount off order automatic discount with optional minimum spend or minimum quantity requirements.",
  },
  free_products: {
    label: "Free Gift with Spend",
    shortLabel: "Free Gift",
    color: "#d97706",
    description:
      "Automatically unlock and add a free gift product when shoppers hit a minimum spend.",
  },
  free_shipping: {
    label: "Free Shipping",
    shortLabel: "Free Shipping",
    color: "#0891b2",
    description:
      "Native Shopify Free shipping automatic discount with country targeting, max shipping rate cap, and optional minimum spend or quantity.",
  },
  bundle: {
    label: "Bundle Discount",
    shortLabel: "Bundle",
    color: "#db2777",
    description:
      "Offer a fixed bundle price or % discount when shoppers purchase selected products together.",
  },
  ai_create_sale: {
    label: "Auto Create Sale",
    shortLabel: "Auto Sale",
    color: "#15803d",
    description:
      "Automatically selects optimal products based on sales velocity, inventory levels, and past sales.",
  },
};

export const AI_PROVIDER_MODELS: Record<
  Exclude<AiProvider, "custom">,
  Array<{ id: string; label: string }>
> = {
  openai: [
    { id: "gpt-4o-mini", label: "GPT-4o Mini (Recommended)" },
    { id: "gpt-4o", label: "GPT-4o" },
    { id: "gpt-4.1", label: "GPT-4.1" },
    { id: "gpt-4.1-mini", label: "GPT-4.1 Mini" },
    { id: "gpt-5", label: "GPT-5" },
    { id: "gpt-5-mini", label: "GPT-5 Mini" },
    { id: "o4-mini", label: "o4-mini" },
    { id: "o3-mini", label: "o3-mini" },
  ],
  gemini: [
    { id: "gemini-2.5-flash", label: "Gemini 2.5 Flash (Recommended)" },
    { id: "gemini-2.5-pro", label: "Gemini 2.5 Pro" },
    { id: "gemini-2.5-flash-lite", label: "Gemini 2.5 Flash Lite" },
    { id: "gemini-3-flash-preview", label: "Gemini 3.0 Flash Preview" },
  ],
  anthropic: [
    { id: "claude-sonnet-4-6", label: "Claude Sonnet 4.6 (Recommended)" },
    { id: "claude-haiku-4-5", label: "Claude Haiku 4.5" },
    { id: "claude-opus-4-6", label: "Claude Opus 4.6" },
    { id: "claude-sonnet-4-5-20250929", label: "Claude Sonnet 4.5" },
  ],
  xai: [
    { id: "grok-4", label: "Grok 4 (Recommended)" },
    { id: "grok-3", label: "Grok 3" },
    { id: "grok-3-mini", label: "Grok 3 Mini" },
  ],
};

export function getDefaultAiModel(provider: AiProvider): string {
  switch (provider) {
    case "gemini":
      return "gemini-2.5-flash";
    case "anthropic":
      return "claude-sonnet-4-6";
    case "xai":
      return "grok-4";
    case "openai":
    case "custom":
    default:
      return "gpt-4o-mini";
  }
}

export function computeCampaignStatus(
  startsAt: Date,
  endsAt: Date,
  storedStatus?: string,
  now: Date = new Date(),
): CampaignStatus {
  if (storedStatus === "paused") return "paused";
  if (now < startsAt) return "scheduled";
  if (now >= startsAt && now <= endsAt) return "active";
  return "ended";
}
