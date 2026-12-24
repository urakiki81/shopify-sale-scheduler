import { useEffect, useMemo, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Banner,
  BlockStack,
  Box,
  Button,
  Checkbox,
  Divider,
  InlineGrid,
  InlineStack,
  Modal,
  Select,
  Tag,
  Text,
  TextField,
  Thumbnail,
} from "@shopify/polaris";
import { XIcon } from "@shopify/polaris-icons";
import { findCampaignConflicts } from "../lib/conflicts";
import {
  DISCOUNT_TYPE_META,
  type BogoItemTarget,
  type BulkTier,
  type BundleItemTarget,
  type CampaignDTO,
  type DiscountMethod,
  type DiscountType,
  type SidekickPrefill,
} from "../lib/types";
import { DiscountMethodSection } from "./DiscountMethodSection";

interface DynamicSaleModalProps {
  open: boolean;
  discountType: DiscountType;
  editingCampaign: CampaignDTO | null;
  allCampaigns?: CampaignDTO[];
  sidekickPrefill?: SidekickPrefill | null;
  defaultStartIso: string;
  defaultEndIso: string;
  currencyCode: string;
  onClose: () => void;
  onSaved: (savedId?: string) => void;
  onDelete?: (campaignId: string) => Promise<void>;
}

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function DynamicSaleModal({
  open,
  discountType,
  editingCampaign,
  allCampaigns = [],
  sidekickPrefill,
  defaultStartIso,
  defaultEndIso,
  currencyCode,
  onClose,
  onSaved,
  onDelete,
}: DynamicSaleModalProps) {
  const shopify = useAppBridge();
  const meta = DISCOUNT_TYPE_META[discountType];

  const [name, setName] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [notice, setNotice] = useState("");

  // Discount Method (Automatic vs Discount Code)
  const [discountMethod, setDiscountMethod] =
    useState<DiscountMethod>("automatic");
  const [discountCode, setDiscountCode] = useState("");
  const [hasUsageLimit, setHasUsageLimit] = useState(false);
  const [usageLimit, setUsageLimit] = useState("100");
  const [appliesOncePerCustomer, setAppliesOncePerCustomer] = useState(false);

  // Native Shopify Buy X Get Y (BOGO) state
  const [buyConditionType, setBuyConditionType] = useState<"quantity" | "amount">("quantity");
  const [buyQuantity, setBuyQuantity] = useState("1");
  const [buyAmount, setBuyAmount] = useState("50");
  const [buyTargetMode, setBuyTargetMode] = useState<"products" | "collections">("products");
  const [buyItems, setBuyItems] = useState<BogoItemTarget[]>([]);

  const [getQuantity, setGetQuantity] = useState("1");
  const [getTargetMode, setGetTargetMode] = useState<"products" | "collections">("products");
  const [getItems, setGetItems] = useState<BogoItemTarget[]>([]);

  const [bogoEffectType, setBogoEffectType] = useState<"free" | "percentage" | "amount">("free");
  const [bogoDiscountPct, setBogoDiscountPct] = useState("50");
  const [bogoAmountOff, setBogoAmountOff] = useState("10");
  const [hasMaxUsesPerOrder, setHasMaxUsesPerOrder] = useState(false);
  const [usesPerOrderLimit, setUsesPerOrderLimit] = useState("1");
  const [appliesOnOneTimePurchase, setAppliesOnOneTimePurchase] = useState(true);
  const [appliesOnSubscription, setAppliesOnSubscription] = useState(false);

  // Bulk Discount state
  const [bulkTargets, setBulkTargets] = useState<
    Array<{
      type: "product" | "variant" | "collection";
      id: string;
      title: string;
      imageUrl?: string;
      variantIds?: string[];
      totalVariantsCount?: number;
    }>
  >([]);
  const [tiers, setTiers] = useState<BulkTier[]>([
    { minQty: 5, discount: 5 },
    { minQty: 10, discount: 10 },
  ]);
  const [appliesTo, setAppliesTo] = useState<"qualifying" | "all">("qualifying");

  // Amount Off Order (Total Spend) / Free Gift / Free Shipping state
  const [minRequirementType, setMinRequirementType] = useState<
    "none" | "subtotal" | "quantity"
  >("subtotal");
  const [threshold, setThreshold] = useState("50");
  const [minQuantity, setMinQuantity] = useState("2");
  const [discountAmount, setDiscountAmount] = useState("10");
  const [amountType, setAmountType] = useState<"percentage" | "fixed">("percentage");
  const [giftProductId, setGiftProductId] = useState("");
  const [giftVariantId, setGiftVariantId] = useState("");
  const [giftTitle, setGiftTitle] = useState("");
  const [giftImageUrl, setGiftImageUrl] = useState("");
  const [autoAddToCart, setAutoAddToCart] = useState(true);

  // Native Shopify Free Shipping state
  const [destinationType, setDestinationType] = useState<"all" | "countries">("all");
  const [countryCodesInput, setCountryCodesInput] = useState("US, CA");
  const [hasMaxShippingPrice, setHasMaxShippingPrice] = useState(false);
  const [maximumShippingPrice, setMaximumShippingPrice] = useState("25");

  // Bundle state
  const [bundleItems, setBundleItems] = useState<BundleItemTarget[]>([]);
  const [bundlePricingMode, setBundlePricingMode] = useState<
    "percentage" | "fixed_price" | "fixed_off"
  >("percentage");
  const [bundleDiscountValue, setBundleDiscountValue] = useState("15");

  // Shared exclusions & combinations
  const [excludedProducts, setExcludedProducts] = useState<
    Array<{ id: string; title: string }>
  >([]);
  const [excludedCollections, setExcludedCollections] = useState<
    Array<{ id: string; title: string }>
  >([]);
  const [combinesProduct, setCombinesProduct] = useState(true);
  const [combinesOrder, setCombinesOrder] = useState(true);
  const [combinesShipping, setCombinesShipping] = useState(true);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const liveConflicts = useMemo(() => {
    if (!startsAt || !endsAt || allCampaigns.length === 0) return [];
    const productIds = new Set<string>();
    const collectionIds = new Set<string>();
    for (const t of [...buyItems, ...getItems]) {
      if (t.type === "collection") collectionIds.add(t.id);
      else productIds.add(t.id);
    }
    for (const t of bulkTargets) {
      if (t.type === "collection") collectionIds.add(t.id);
      else productIds.add(t.id);
    }
    for (const b of bundleItems) {
      if (b.productId) productIds.add(b.productId);
    }
    return findCampaignConflicts(
      {
        id: editingCampaign?.id,
        discountType,
        startsAt,
        endsAt,
        productIds: Array.from(productIds),
        collectionIds: Array.from(collectionIds),
        combinesWithProductDiscounts: combinesProduct,
        combinesWithOrderDiscounts: combinesOrder,
        combinesWithShippingDiscounts: combinesShipping,
      },
      allCampaigns,
    );
  }, [
    startsAt,
    endsAt,
    discountType,
    buyItems,
    getItems,
    bulkTargets,
    bundleItems,
    combinesProduct,
    combinesOrder,
    combinesShipping,
    editingCampaign?.id,
    allCampaigns,
  ]);

  useEffect(() => {
    if (!open) return;
    setError(null);

    if (editingCampaign) {
      const cfg = (editingCampaign.config ?? {}) as Record<string, unknown>;
      setName(editingCampaign.name);
      setStartsAt(toDatetimeLocalValue(editingCampaign.startsAt));
      setEndsAt(toDatetimeLocalValue(editingCampaign.endsAt));
      setNotice(String(cfg.notice ?? ""));
      setDiscountMethod(cfg.discountMethod === "code" ? "code" : "automatic");
      setDiscountCode(String(cfg.discountCode ?? ""));
      const uLim = cfg.usageLimit;
      setHasUsageLimit(Boolean(uLim && Number(uLim) > 0));
      setUsageLimit(String(uLim && Number(uLim) > 0 ? uLim : 100));
      setAppliesOncePerCustomer(Boolean(cfg.appliesOncePerCustomer));
      const loadedBuy = (cfg.buyItems as BogoItemTarget[]) ?? [];
      const loadedGet = (cfg.getItems as BogoItemTarget[]) ?? [];
      setBuyItems(loadedBuy);
      setGetItems(loadedGet);
      setBuyConditionType(
        cfg.buyConditionType === "amount" ? "amount" : "quantity",
      );
      setBuyQuantity(String(cfg.buyQuantity ?? loadedBuy[0]?.qty ?? 1));
      setBuyAmount(String(cfg.buyAmount ?? 50));
      setBuyTargetMode(
        cfg.buyTargetMode === "collections" ||
          (loadedBuy.length > 0 && loadedBuy[0].type === "collection")
          ? "collections"
          : "products",
      );
      setGetQuantity(String(cfg.getQuantity ?? loadedGet[0]?.qty ?? 1));
      setGetTargetMode(
        cfg.getTargetMode === "collections" ||
          (loadedGet.length > 0 && loadedGet[0].type === "collection")
          ? "collections"
          : "products",
      );
      const loadedPct = Number(cfg.discountPercentage ?? 100);
      setBogoEffectType(
        cfg.discountEffectType === "amount"
          ? "amount"
          : cfg.discountEffectType === "percentage" ||
              (cfg.discountEffectType === undefined && loadedPct < 100)
            ? "percentage"
            : "free",
      );
      setBogoDiscountPct(String(loadedPct < 100 ? loadedPct : 50));
      setBogoAmountOff(String(cfg.discountAmountOff ?? 10));
      const limitVal = cfg.usesPerOrderLimit;
      setHasMaxUsesPerOrder(Boolean(limitVal && Number(limitVal) > 0));
      setUsesPerOrderLimit(String(limitVal && Number(limitVal) > 0 ? limitVal : 1));
      setAppliesOnOneTimePurchase(cfg.appliesOnOneTimePurchase !== false);
      setAppliesOnSubscription(cfg.appliesOnSubscription === true);
      setBulkTargets(
        (cfg.targets as Array<{
          type: "product" | "variant" | "collection";
          id: string;
          title: string;
          imageUrl?: string;
          variantIds?: string[];
          totalVariantsCount?: number;
        }>) ?? [],
      );
      setTiers(
        (cfg.tiers as BulkTier[]) ?? [
          { minQty: 5, discount: 5 },
          { minQty: 10, discount: 10 },
        ],
      );
      setAppliesTo((cfg.appliesTo as "qualifying" | "all") ?? "qualifying");
      setMinRequirementType(
        cfg.minRequirementType === "none"
          ? "none"
          : cfg.minRequirementType === "quantity"
            ? "quantity"
            : "subtotal",
      );
      setThreshold(String(cfg.threshold ?? 50));
      setMinQuantity(String(cfg.minQuantity ?? 2));
      setDiscountAmount(String(cfg.discountAmount ?? 10));
      setAmountType((cfg.amountType as "percentage" | "fixed") ?? "percentage");
      setGiftProductId(String(cfg.giftProductId ?? ""));
      setGiftVariantId(String(cfg.giftVariantId ?? ""));
      setGiftTitle(String(cfg.giftTitle ?? ""));
      setGiftImageUrl(String(cfg.giftImageUrl ?? ""));
      setAutoAddToCart(cfg.autoAddToCart !== false);
      setDestinationType(
        cfg.destinationType === "countries" ? "countries" : "all",
      );
      setCountryCodesInput(
        Array.isArray(cfg.countryCodes) && cfg.countryCodes.length > 0
          ? (cfg.countryCodes as string[]).join(", ")
          : "US, CA",
      );
      setHasMaxShippingPrice(Boolean(cfg.hasMaxShippingPrice));
      setMaximumShippingPrice(String(cfg.maximumShippingPrice ?? 25));
      setBundleItems((cfg.items as BundleItemTarget[]) ?? []);
      setBundlePricingMode(
        (cfg.pricingMode as "percentage" | "fixed_price" | "fixed_off") ??
          "percentage",
      );
      setBundleDiscountValue(String(cfg.discountValue ?? 15));
      setExcludedProducts(
        ((cfg.excludedProductIds as string[]) ?? []).map((id) => ({
          id,
          title: id.split("/").pop() || id,
        })),
      );
      setExcludedCollections(
        ((cfg.excludedCollectionIds as string[]) ?? []).map((id) => ({
          id,
          title: id.split("/").pop() || id,
        })),
      );
      setCombinesProduct(cfg.combinesWithProductDiscounts !== false);
      setCombinesOrder(cfg.combinesWithOrderDiscounts !== false);
      setCombinesShipping(cfg.combinesWithShippingDiscounts !== false);
    } else {
      setName(meta.label);
      setStartsAt(toDatetimeLocalValue(defaultStartIso));
      setEndsAt(toDatetimeLocalValue(defaultEndIso));
      setNotice("");
      setDiscountMethod("automatic");
      setDiscountCode("");
      setHasUsageLimit(false);
      setUsageLimit("100");
      setAppliesOncePerCustomer(false);
      setBuyConditionType("quantity");
      setBuyQuantity("1");
      setBuyAmount("50");
      setBuyTargetMode("products");
      setBuyItems([]);
      setGetQuantity("1");
      setGetTargetMode("products");
      setGetItems([]);
      setBogoEffectType("free");
      setBogoDiscountPct("50");
      setBogoAmountOff("10");
      setHasMaxUsesPerOrder(false);
      setUsesPerOrderLimit("1");
      setAppliesOnOneTimePurchase(true);
      setAppliesOnSubscription(false);
      setBulkTargets([]);
      setTiers([
        { minQty: 5, discount: 5 },
        { minQty: 10, discount: 10 },
      ]);
      setAppliesTo("qualifying");
      setMinRequirementType("subtotal");
      setThreshold("50");
      setMinQuantity("2");
      setDiscountAmount("10");
      setAmountType("percentage");
      setGiftProductId("");
      setGiftVariantId("");
      setGiftTitle("");
      setGiftImageUrl("");
      setAutoAddToCart(true);
      setDestinationType("all");
      setCountryCodesInput("US, CA");
      setHasMaxShippingPrice(false);
      setMaximumShippingPrice("25");
      setBundleItems([]);
      setBundlePricingMode("percentage");
      setBundleDiscountValue("15");
      setExcludedProducts([]);
      setExcludedCollections([]);
      setCombinesProduct(true);
      setCombinesOrder(true);
      setCombinesShipping(true);
    }

    // Apply Shopify Sidekick suggested overrides (dates, title, discount amount, method/code, requirements)
    if (sidekickPrefill) {
      if (sidekickPrefill.name) setName(sidekickPrefill.name);
      if (sidekickPrefill.startsAt) {
        const dt = toDatetimeLocalValue(sidekickPrefill.startsAt);
        if (dt) setStartsAt(dt);
      }
      if (sidekickPrefill.endsAt) {
        const dt = toDatetimeLocalValue(sidekickPrefill.endsAt);
        if (dt) setEndsAt(dt);
      }
      if (sidekickPrefill.discountMethod) {
        setDiscountMethod(sidekickPrefill.discountMethod);
      }
      if (sidekickPrefill.discountCode) {
        setDiscountMethod("code");
        setDiscountCode(sidekickPrefill.discountCode);
      }
      if (sidekickPrefill.discountMode) {
        setAmountType(
          sidekickPrefill.discountMode === "fixed" ? "fixed" : "percentage",
        );
        setBundlePricingMode(
          sidekickPrefill.discountMode === "fixed" ? "fixed_off" : "percentage",
        );
      }
      if (sidekickPrefill.discountValue !== undefined) {
        setDiscountAmount(String(sidekickPrefill.discountValue));
        setBundleDiscountValue(String(sidekickPrefill.discountValue));
        if (sidekickPrefill.bogoEffectType === "amount") {
          setBogoAmountOff(String(sidekickPrefill.discountValue));
        } else if (sidekickPrefill.bogoEffectType === "percentage") {
          setBogoDiscountPct(String(sidekickPrefill.discountValue));
        }
      }
      if (sidekickPrefill.minSubtotal !== undefined) {
        if (sidekickPrefill.minSubtotal > 0) {
          setMinRequirementType("subtotal");
          setThreshold(String(sidekickPrefill.minSubtotal));
          if (discountType === "buy_x_for_y_discount") {
            setBuyConditionType("amount");
            setBuyAmount(String(sidekickPrefill.minSubtotal));
          }
        } else {
          setMinRequirementType("none");
        }
      }
      if (sidekickPrefill.minQuantity !== undefined && sidekickPrefill.minQuantity > 0) {
        setMinRequirementType("quantity");
        setMinQuantity(String(sidekickPrefill.minQuantity));
      }
      if (sidekickPrefill.buyQuantity !== undefined && sidekickPrefill.buyQuantity > 0) {
        setBuyConditionType("quantity");
        setBuyQuantity(String(sidekickPrefill.buyQuantity));
      }
      if (sidekickPrefill.getQuantity !== undefined && sidekickPrefill.getQuantity > 0) {
        setGetQuantity(String(sidekickPrefill.getQuantity));
      }
      if (sidekickPrefill.bogoEffectType) {
        setBogoEffectType(sidekickPrefill.bogoEffectType);
      }
    }
  }, [
    open,
    editingCampaign,
    sidekickPrefill,
    defaultStartIso,
    defaultEndIso,
    discountType,
    meta.label,
  ]);

  const pickResources = async (
    resourceType: "product" | "collection",
    multiple = true,
    selectionIds?: Array<{ id: string; variants?: Array<{ id: string }> }>,
    query?: string,
  ) => {
    const validSelectionIds = (selectionIds ?? []).filter(
      (s) => typeof s.id === "string" && s.id.startsWith("gid://shopify/"),
    );

    try {
      const picked = await shopify.resourcePicker({
        type: resourceType,
        multiple,
        ...(validSelectionIds.length > 0
          ? { selectionIds: validSelectionIds }
          : {}),
        ...(query ? { query } : {}),
      });
      return (picked ?? []) as Array<{
        id: string;
        title: string;
        totalVariants?: number;
        image?: { originalSrc?: string };
        images?: Array<{ originalSrc?: string }>;
        variants?: Array<{ id: string; title?: string; price?: string }>;
      }>;
    } catch (firstErr) {
      // If App Bridge rejected selectionIds/query, retry with a clean picker call
      if (validSelectionIds.length > 0 || query) {
        try {
          const fallbackPicked = await shopify.resourcePicker({
            type: resourceType,
            multiple,
          });
          return (fallbackPicked ?? []) as Array<{
            id: string;
            title: string;
            totalVariants?: number;
            image?: { originalSrc?: string };
            images?: Array<{ originalSrc?: string }>;
            variants?: Array<{ id: string; title?: string; price?: string }>;
          }>;
        } catch (fallbackErr) {
          console.error("[DynamicSaleModal] resourcePicker failed:", fallbackErr);
          setError(
            "Could not open Shopify's resource picker. Please refresh the page to reconnect Shopify Admin.",
          );
          return [];
        }
      }
      console.error("[DynamicSaleModal] resourcePicker failed:", firstErr);
      setError(
        "Could not open Shopify's resource picker. Please refresh the page to reconnect Shopify Admin.",
      );
      return [];
    }
  };

  const mapPickedProductsToBogo = (
    picked: Array<{
      id: string;
      title: string;
      totalVariants?: number;
      images?: Array<{ originalSrc?: string }>;
      variants?: Array<{ id: string }>;
    }>,
    qty: number,
  ): BogoItemTarget[] =>
    picked.map((p) => {
      const vIds = (p.variants ?? []).map((v) => v.id);
      return {
        type: "product" as const,
        id: p.id,
        variantId: vIds[0],
        variantIds: vIds,
        totalVariantsCount: p.totalVariants ?? (vIds.length || 1),
        title: p.title,
        imageUrl: p.images?.[0]?.originalSrc ?? "",
        qty,
      };
    });

  const handleEditBogoProduct = async (
    side: "buy" | "get",
    targetItem: BogoItemTarget,
  ) => {
    const qty =
      side === "buy"
        ? parseInt(buyQuantity, 10) || 1
        : parseInt(getQuantity, 10) || 1;
    const picked = await pickResources(
      "product",
      false,
      [
        {
          id: targetItem.id,
          ...(targetItem.variantIds && targetItem.variantIds.length > 0
            ? { variants: targetItem.variantIds.map((id) => ({ id })) }
            : {}),
        },
      ],
      targetItem.title,
    );
    if (picked.length === 0) return;
    const updated = mapPickedProductsToBogo(picked, qty)[0];
    const setter = side === "buy" ? setBuyItems : setGetItems;
    setter((prev) => prev.map((x) => (x.id === targetItem.id ? updated : x)));
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);

    let config: Record<string, unknown> = {
      notice,
      discountMethod,
      discountCode: discountMethod === "code" ? discountCode.trim() : "",
      usageLimit:
        discountMethod === "code" && hasUsageLimit
          ? Math.max(1, parseInt(usageLimit, 10) || 1)
          : null,
      appliesOncePerCustomer:
        discountMethod === "code" ? appliesOncePerCustomer : false,
      combinesWithProductDiscounts: combinesProduct,
      combinesWithOrderDiscounts: combinesOrder,
      combinesWithShippingDiscounts: combinesShipping,
    };

    if (discountType === "buy_x_for_y_discount") {
      const parsedBuyQty = Math.max(1, parseInt(buyQuantity, 10) || 1);
      const parsedGetQty = Math.max(1, parseInt(getQuantity, 10) || 1);
      const normalizedPct =
        bogoEffectType === "free"
          ? 100
          : Math.min(100, Math.max(1, parseFloat(bogoDiscountPct) || 10));
      config = {
        ...config,
        buyConditionType,
        buyQuantity: parsedBuyQty,
        buyAmount: Math.max(0.01, parseFloat(buyAmount) || 0),
        buyTargetMode,
        buyItems: buyItems.map((b) => ({ ...b, qty: parsedBuyQty })),
        getQuantity: parsedGetQty,
        getTargetMode,
        getItems: getItems.map((g) => ({ ...g, qty: parsedGetQty })),
        discountEffectType: bogoEffectType,
        discountPercentage: normalizedPct,
        discountAmountOff: Math.max(0.01, parseFloat(bogoAmountOff) || 0),
        usesPerOrderLimit: hasMaxUsesPerOrder
          ? Math.max(1, parseInt(usesPerOrderLimit, 10) || 1)
          : null,
        appliesOnOneTimePurchase,
        appliesOnSubscription,
      };
    } else if (discountType === "bulk_discount") {
      config = {
        ...config,
        targets: bulkTargets,
        tiers,
        appliesTo,
        excludedProductIds: excludedProducts.map((p) => p.id),
        excludedCollectionIds: excludedCollections.map((c) => c.id),
      };
    } else if (discountType === "total_spend") {
      config = {
        ...config,
        minRequirementType,
        threshold:
          minRequirementType === "subtotal" ? parseFloat(threshold) || 0 : 0,
        minQuantity:
          minRequirementType === "quantity"
            ? Math.max(1, parseInt(minQuantity, 10) || 1)
            : undefined,
        discountAmount: parseFloat(discountAmount) || 0,
        amountType,
        appliesOnOneTimePurchase,
        appliesOnSubscription,
      };
    } else if (discountType === "free_products") {
      config = {
        ...config,
        threshold: parseFloat(threshold) || 0,
        giftProductId,
        giftVariantId,
        giftTitle,
        giftImageUrl,
        autoAddToCart,
        excludedProductIds: excludedProducts.map((p) => p.id),
        excludedCollectionIds: excludedCollections.map((c) => c.id),
      };
    } else if (discountType === "free_shipping") {
      const parsedCodes = countryCodesInput
        .split(/[,\s]+/)
        .map((c) => c.trim().toUpperCase())
        .filter((c) => /^[A-Z]{2}$/.test(c));
      config = {
        ...config,
        destinationType,
        countryCodes: destinationType === "countries" ? parsedCodes : [],
        hasMaxShippingPrice,
        maximumShippingPrice: hasMaxShippingPrice
          ? Math.max(0.01, parseFloat(maximumShippingPrice) || 0)
          : null,
        minRequirementType,
        threshold:
          minRequirementType === "subtotal" ? parseFloat(threshold) || 0 : 0,
        minQuantity:
          minRequirementType === "quantity"
            ? Math.max(1, parseInt(minQuantity, 10) || 1)
            : undefined,
        appliesOnOneTimePurchase,
        appliesOnSubscription,
      };
    } else if (discountType === "bundle") {
      config = {
        ...config,
        items: bundleItems,
        pricingMode: bundlePricingMode,
        discountValue: parseFloat(bundleDiscountValue) || 0,
      };
    }

    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "save",
          campaign: {
            id: editingCampaign?.id,
            name,
            discountType,
            startsAt: new Date(startsAt).toISOString(),
            endsAt: new Date(endsAt).toISOString(),
            config,
          },
        }),
      });
      const rawText = await res.text();
      let data: {
        ok: boolean;
        error?: string;
        warnings?: string[];
        campaign?: { id?: string };
      };
      try {
        data = JSON.parse(rawText) as {
          ok: boolean;
          error?: string;
          warnings?: string[];
          campaign?: { id?: string };
        };
      } catch {
        setError(
          `Server error (HTTP ${res.status}). If you recently updated the schema, restart \`npm run dev\`.`,
        );
        return;
      }
      if (!data.ok) {
        setError(data.error || "Could not save campaign.");
      } else if (data.warnings && data.warnings.length > 0) {
        onSaved(data.campaign?.id ?? editingCampaign?.id);
        setError(`Saved to calendar, but Shopify reported: ${data.warnings.join(" | ")}`);
      } else {
        shopify.toast.show(
          editingCampaign
            ? "Campaign updated & synced to Shopify Discounts!"
            : "Campaign scheduled & synced to Shopify Discounts!",
        );
        onSaved(data.campaign?.id ?? editingCampaign?.id);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Network error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={editingCampaign ? `Edit ${meta.label}` : `New ${meta.label}`}
      primaryAction={{
        content: editingCampaign ? "Update & Sync" : "Save & Sync",
        loading: saving,
        onAction: handleSave,
      }}
      secondaryActions={[
        ...(editingCampaign && onDelete
          ? [
              {
                content: "Delete",
                destructive: true,
                onAction: async () => {
                  await onDelete(editingCampaign.id);
                  onClose();
                },
              },
            ]
          : []),
        { content: "Cancel", onAction: onClose },
      ]}
      size="large"
    >
      <Modal.Section>
        <BlockStack gap="400">
          {sidekickPrefill && (
            <Banner tone="info" title="Pre-filled by Shopify Sidekick">
              <p>
                {editingCampaign
                  ? "Sidekick applied your requested changes below. Review the updated schedule/details and click Update & Sync to save."
                  : "Sidekick filled in your campaign details below. Review the settings (and pick products if needed), then click Save & Sync."}
              </p>
            </Banner>
          )}
          {error && (
            <Banner tone="critical" onDismiss={() => setError(null)}>
              <p>{error}</p>
            </Banner>
          )}
          {liveConflicts.length > 0 && (
            <Banner
              tone="warning"
              title={`Schedule overlap detected (${liveConflicts.length})`}
            >
              <BlockStack gap="100">
                {liveConflicts.slice(0, 3).map((cf) => (
                  <Text key={cf.otherId} as="p" variant="bodySm">
                    {cf.reason}
                  </Text>
                ))}
              </BlockStack>
            </Banner>
          )}

          <TextField
            label="Campaign Name"
            value={name}
            onChange={setName}
            autoComplete="off"
          />

          <DiscountMethodSection
            method={discountMethod}
            code={discountCode}
            hasUsageLimit={hasUsageLimit}
            usageLimit={usageLimit}
            appliesOncePerCustomer={appliesOncePerCustomer}
            onChangeMethod={setDiscountMethod}
            onChangeCode={setDiscountCode}
            onChangeHasUsageLimit={setHasUsageLimit}
            onChangeUsageLimit={setUsageLimit}
            onChangeAppliesOncePerCustomer={setAppliesOncePerCustomer}
          />

          <InlineGrid columns={2} gap="300">
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <Text as="span" variant="bodyMd">
                Start Date & Time
              </Text>
              <input
                type="datetime-local"
                value={startsAt}
                onChange={(e) => setStartsAt(e.target.value)}
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: "1px solid #8c9196",
                }}
              />
            </label>
            <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
              <Text as="span" variant="bodyMd">
                End Date & Time
              </Text>
              <input
                type="datetime-local"
                value={endsAt}
                onChange={(e) => setEndsAt(e.target.value)}
                style={{
                  padding: "8px 10px",
                  borderRadius: 8,
                  border: "1px solid #8c9196",
                }}
              />
            </label>
          </InlineGrid>

          <Divider />

          {/* Native Shopify Buy X Get Y Builder */}
          {discountType === "buy_x_for_y_discount" && (
            <BlockStack gap="400">
              {/* CUSTOMER BUYS */}
              <Box
                background="bg-surface-secondary"
                padding="300"
                borderRadius="200"
              >
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Customer buys
                  </Text>

                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <Select
                      label="Requirement"
                      options={[
                        { label: "Minimum quantity of items", value: "quantity" },
                        { label: "Minimum purchase amount", value: "amount" },
                      ]}
                      value={buyConditionType}
                      onChange={(v) =>
                        setBuyConditionType(v as "quantity" | "amount")
                      }
                    />
                    {buyConditionType === "quantity" ? (
                      <TextField
                        label="Quantity"
                        type="number"
                        min={1}
                        value={buyQuantity}
                        onChange={setBuyQuantity}
                        autoComplete="off"
                      />
                    ) : (
                      <TextField
                        label={`Amount (${currencyCode})`}
                        type="number"
                        prefix={currencyCode}
                        min={0.01}
                        step={0.01}
                        value={buyAmount}
                        onChange={setBuyAmount}
                        autoComplete="off"
                      />
                    )}
                  </InlineGrid>

                  <InlineStack align="space-between" blockAlign="end" gap="300">
                    <div style={{ flex: 1 }}>
                      <Select
                        label="Any items from"
                        options={[
                          { label: "Specific products", value: "products" },
                          { label: "Specific collections", value: "collections" },
                        ]}
                        value={buyTargetMode}
                        onChange={(v) => {
                          const next = v as "products" | "collections";
                          if (next !== buyTargetMode) {
                            setBuyTargetMode(next);
                            setBuyItems([]);
                          }
                        }}
                      />
                    </div>
                    <Button
                      onClick={async () => {
                        const qty = parseInt(buyQuantity, 10) || 1;
                        if (buyTargetMode === "products") {
                          const existingSel = buyItems
                            .filter((b) => b.type === "product")
                            .map((b) => ({
                              id: b.id,
                              ...(b.variantIds?.length
                                ? { variants: b.variantIds.map((id) => ({ id })) }
                                : {}),
                            }));
                          const picked = await pickResources(
                            "product",
                            true,
                            existingSel,
                          );
                          if (picked.length > 0) {
                            setBuyItems(mapPickedProductsToBogo(picked, qty));
                          }
                        } else {
                          const existingSel = buyItems
                            .filter((b) => b.type === "collection")
                            .map((b) => ({ id: b.id }));
                          const picked = await pickResources(
                            "collection",
                            true,
                            existingSel,
                          );
                          if (picked.length > 0) {
                            setBuyItems(
                              picked.map((c) => ({
                                type: "collection" as const,
                                id: c.id,
                                title: c.title,
                                imageUrl: c.image?.originalSrc ?? "",
                                qty,
                              })),
                            );
                          }
                        }
                      }}
                    >
                      Browse {buyTargetMode === "products" ? "Products" : "Collections"}
                    </Button>
                  </InlineStack>

                  {buyItems.length > 0 && (
                    <BlockStack gap="200">
                      {buyItems.map((item, idx) => {
                        const selectedVarCount = item.variantIds?.length ?? 0;
                        const totalVarCount = item.totalVariantsCount ?? 0;
                        const subtitle =
                          item.type === "collection"
                            ? "Collection"
                            : totalVarCount > 1
                              ? `(${selectedVarCount || totalVarCount} of ${totalVarCount} variants selected)`
                              : "Product";
                        return (
                          <Box
                            key={item.id}
                            padding="200"
                            background="bg-surface"
                            borderColor="border"
                            borderWidth="025"
                            borderRadius="200"
                          >
                            <InlineStack
                              align="space-between"
                              blockAlign="center"
                              gap="300"
                            >
                              <InlineStack gap="300" blockAlign="center">
                                <Thumbnail
                                  source={
                                    item.imageUrl ||
                                    "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_small.png"
                                  }
                                  alt={item.title}
                                  size="small"
                                />
                                <BlockStack gap="050">
                                  <Text
                                    as="span"
                                    variant="bodyMd"
                                    fontWeight="semibold"
                                  >
                                    {item.title}
                                  </Text>
                                  <Text as="span" variant="bodySm" tone="subdued">
                                    {subtitle}
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                              <InlineStack gap="300" blockAlign="center">
                                {item.type === "product" && totalVarCount > 1 && (
                                  <Button
                                    variant="plain"
                                    onClick={() =>
                                      handleEditBogoProduct("buy", item)
                                    }
                                  >
                                    Edit
                                  </Button>
                                )}
                                <Button
                                  variant="plain"
                                  icon={XIcon}
                                  accessibilityLabel={`Remove ${item.title}`}
                                  onClick={() =>
                                    setBuyItems((prev) =>
                                      prev.filter((_, i) => i !== idx),
                                    )
                                  }
                                />
                              </InlineStack>
                            </InlineStack>
                          </Box>
                        );
                      })}
                    </BlockStack>
                  )}
                </BlockStack>
              </Box>

              {/* CUSTOMER GETS */}
              <Box
                background="bg-surface-secondary"
                padding="300"
                borderRadius="200"
              >
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Customer gets
                  </Text>
                  <Text as="p" variant="bodySm" tone="subdued">
                    Customers must add the quantity of items specified below to their cart.
                  </Text>

                  <InlineGrid columns={{ xs: 1, sm: 3 }} gap="300">
                    <TextField
                      label="Quantity"
                      type="number"
                      min={1}
                      value={getQuantity}
                      onChange={setGetQuantity}
                      autoComplete="off"
                    />
                    <Select
                      label="Any items from"
                      options={[
                        { label: "Specific products", value: "products" },
                        { label: "Specific collections", value: "collections" },
                      ]}
                      value={getTargetMode}
                      onChange={(v) => {
                        const next = v as "products" | "collections";
                        if (next !== getTargetMode) {
                          setGetTargetMode(next);
                          setGetItems([]);
                        }
                      }}
                    />
                    <div style={{ display: "flex", alignItems: "flex-end" }}>
                      <Button
                        fullWidth
                        onClick={async () => {
                          const qty = parseInt(getQuantity, 10) || 1;
                          if (getTargetMode === "products") {
                            const existingSel = getItems
                              .filter((g) => g.type === "product")
                              .map((g) => ({
                                id: g.id,
                                ...(g.variantIds?.length
                                  ? {
                                      variants: g.variantIds.map((id) => ({ id })),
                                    }
                                  : {}),
                              }));
                            const picked = await pickResources(
                              "product",
                              true,
                              existingSel,
                            );
                            if (picked.length > 0) {
                              setGetItems(mapPickedProductsToBogo(picked, qty));
                            }
                          } else {
                            const existingSel = getItems
                              .filter((g) => g.type === "collection")
                              .map((g) => ({ id: g.id }));
                            const picked = await pickResources(
                              "collection",
                              true,
                              existingSel,
                            );
                            if (picked.length > 0) {
                              setGetItems(
                                picked.map((c) => ({
                                  type: "collection" as const,
                                  id: c.id,
                                  title: c.title,
                                  imageUrl: c.image?.originalSrc ?? "",
                                  qty,
                                })),
                              );
                            }
                          }
                        }}
                      >
                        Browse {getTargetMode === "products" ? "Products" : "Collections"}
                      </Button>
                    </div>
                  </InlineGrid>

                  {getItems.length > 0 && (
                    <BlockStack gap="200">
                      {getItems.map((item, idx) => {
                        const selectedVarCount = item.variantIds?.length ?? 0;
                        const totalVarCount = item.totalVariantsCount ?? 0;
                        const subtitle =
                          item.type === "collection"
                            ? "Collection"
                            : totalVarCount > 1
                              ? `(${selectedVarCount || totalVarCount} of ${totalVarCount} variants selected)`
                              : "Product";
                        return (
                          <Box
                            key={item.id}
                            padding="200"
                            background="bg-surface"
                            borderColor="border"
                            borderWidth="025"
                            borderRadius="200"
                          >
                            <InlineStack
                              align="space-between"
                              blockAlign="center"
                              gap="300"
                            >
                              <InlineStack gap="300" blockAlign="center">
                                <Thumbnail
                                  source={
                                    item.imageUrl ||
                                    "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_small.png"
                                  }
                                  alt={item.title}
                                  size="small"
                                />
                                <BlockStack gap="050">
                                  <Text
                                    as="span"
                                    variant="bodyMd"
                                    fontWeight="semibold"
                                  >
                                    {item.title}
                                  </Text>
                                  <Text as="span" variant="bodySm" tone="subdued">
                                    {subtitle}
                                  </Text>
                                </BlockStack>
                              </InlineStack>
                              <InlineStack gap="300" blockAlign="center">
                                {item.type === "product" && totalVarCount > 1 && (
                                  <Button
                                    variant="plain"
                                    onClick={() =>
                                      handleEditBogoProduct("get", item)
                                    }
                                  >
                                    Edit
                                  </Button>
                                )}
                                <Button
                                  variant="plain"
                                  icon={XIcon}
                                  accessibilityLabel={`Remove ${item.title}`}
                                  onClick={() =>
                                    setGetItems((prev) =>
                                      prev.filter((_, i) => i !== idx),
                                    )
                                  }
                                />
                              </InlineStack>
                            </InlineStack>
                          </Box>
                        );
                      })}
                    </BlockStack>
                  )}

                  <Divider />

                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <Select
                      label="At a discounted value"
                      options={[
                        { label: "Free", value: "free" },
                        { label: "Percentage off", value: "percentage" },
                        { label: `Amount off each (${currencyCode})`, value: "amount" },
                      ]}
                      value={bogoEffectType}
                      onChange={(v) =>
                        setBogoEffectType(v as "free" | "percentage" | "amount")
                      }
                    />
                    {bogoEffectType === "percentage" && (
                      <TextField
                        label="Percentage"
                        type="number"
                        suffix="%"
                        min={1}
                        max={100}
                        value={bogoDiscountPct}
                        onChange={setBogoDiscountPct}
                        autoComplete="off"
                      />
                    )}
                    {bogoEffectType === "amount" && (
                      <TextField
                        label={`Amount off each (${currencyCode})`}
                        type="number"
                        prefix={currencyCode}
                        min={0.01}
                        step={0.01}
                        value={bogoAmountOff}
                        onChange={setBogoAmountOff}
                        autoComplete="off"
                      />
                    )}
                  </InlineGrid>
                </BlockStack>
              </Box>

              {/* MAX USES PER ORDER & PURCHASE TYPES */}
              <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                <BlockStack gap="200">
                  <Checkbox
                    label="Set a maximum number of uses per order"
                    checked={hasMaxUsesPerOrder}
                    onChange={setHasMaxUsesPerOrder}
                  />
                  {hasMaxUsesPerOrder && (
                    <div style={{ maxWidth: 160 }}>
                      <TextField
                        label="Max uses per order"
                        labelHidden
                        type="number"
                        min={1}
                        value={usesPerOrderLimit}
                        onChange={setUsesPerOrderLimit}
                        autoComplete="off"
                      />
                    </div>
                  )}
                </BlockStack>

                <BlockStack gap="100">
                  <Text as="p" variant="bodySm" fontWeight="semibold">
                    Purchase types
                  </Text>
                  <Checkbox
                    label="One-time purchase"
                    checked={appliesOnOneTimePurchase}
                    onChange={setAppliesOnOneTimePurchase}
                  />
                  <Checkbox
                    label="Subscription"
                    checked={appliesOnSubscription}
                    onChange={setAppliesOnSubscription}
                  />
                </BlockStack>
              </InlineGrid>
            </BlockStack>
          )}

          {/* Bulk / Tiered Discount Builder */}
          {discountType === "bulk_discount" && (
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="h3" variant="headingSm">
                  Target Products / Collections (leave empty for store-wide)
                </Text>
                <InlineStack gap="200">
                  <Button
                    onClick={async () => {
                      const existingProductSelections = bulkTargets
                        .filter((t) => t.type === "product")
                        .map((t) => ({
                          id: t.id,
                          ...(t.variantIds && t.variantIds.length > 0
                            ? {
                                variants: t.variantIds.map((vid) => ({
                                  id: vid,
                                })),
                              }
                            : {}),
                        }));
                      const picked = await pickResources(
                        "product",
                        true,
                        existingProductSelections,
                      );
                      if (picked.length === 0) return;
                      setBulkTargets((prev) => {
                        const nonProducts = prev.filter(
                          (x) => x.type !== "product",
                        );
                        const mapped = picked.map((p) => {
                          const vIds = (p.variants ?? []).map((v) => v.id);
                          return {
                            type: "product" as const,
                            id: p.id,
                            title: p.title,
                            imageUrl:
                              p.images?.[0]?.originalSrc ??
                              p.image?.originalSrc ??
                              "",
                            variantIds: vIds,
                            totalVariantsCount:
                              p.totalVariants ?? vIds.length,
                          };
                        });
                        return [...nonProducts, ...mapped];
                      });
                    }}
                  >
                    Products
                  </Button>
                  <Button
                    onClick={async () => {
                      const existingCollections = bulkTargets
                        .filter((t) => t.type === "collection")
                        .map((t) => ({ id: t.id }));
                      const picked = await pickResources(
                        "collection",
                        true,
                        existingCollections,
                      );
                      if (picked.length === 0) return;
                      setBulkTargets((prev) => {
                        const nonCollections = prev.filter(
                          (x) => x.type !== "collection",
                        );
                        const mapped = picked.map((c) => ({
                          type: "collection" as const,
                          id: c.id,
                          title: c.title,
                          imageUrl:
                            c.image?.originalSrc ??
                            c.images?.[0]?.originalSrc ??
                            "",
                        }));
                        return [...nonCollections, ...mapped];
                      });
                    }}
                  >
                    Collections
                  </Button>
                </InlineStack>
              </InlineStack>

              {bulkTargets.length > 0 && (
                <BlockStack gap="200">
                  {bulkTargets.map((item) => {
                    const selectedVarCount = item.variantIds?.length ?? 0;
                    const totalVarCount =
                      item.totalVariantsCount ?? selectedVarCount;
                    const subtitle =
                      item.type === "collection"
                        ? "Collection"
                        : totalVarCount > 1
                          ? `(${selectedVarCount} of ${totalVarCount} variants selected)`
                          : "Product";
                    return (
                      <Box
                        key={item.id}
                        padding="200"
                        background="bg-surface"
                        borderColor="border"
                        borderWidth="025"
                        borderRadius="200"
                      >
                        <InlineStack
                          align="space-between"
                          blockAlign="center"
                          gap="300"
                        >
                          <InlineStack gap="300" blockAlign="center">
                            <Thumbnail
                              source={
                                item.imageUrl ||
                                "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_small.png"
                              }
                              alt={item.title}
                              size="small"
                            />
                            <BlockStack gap="050">
                              <Text
                                as="span"
                                variant="bodyMd"
                                fontWeight="semibold"
                              >
                                {item.title}
                              </Text>
                              <Text as="span" variant="bodySm" tone="subdued">
                                {subtitle}
                              </Text>
                            </BlockStack>
                          </InlineStack>
                          <InlineStack gap="300" blockAlign="center">
                            {item.type === "product" && totalVarCount > 1 && (
                              <Button
                                variant="plain"
                                onClick={async () => {
                                  const picked = await pickResources(
                                    "product",
                                    false,
                                    [
                                      {
                                        id: item.id,
                                        ...(item.variantIds &&
                                        item.variantIds.length > 0
                                          ? {
                                              variants: item.variantIds.map(
                                                (vid) => ({ id: vid }),
                                              ),
                                            }
                                          : {}),
                                      },
                                    ],
                                    item.title,
                                  );
                                  const updated = picked.find(
                                    (p) => p.id === item.id,
                                  );
                                  if (!updated) return;
                                  const nextVIds = (updated.variants ?? []).map(
                                    (v) => v.id,
                                  );
                                  setBulkTargets((prev) =>
                                    prev.map((x) =>
                                      x.id === item.id
                                        ? {
                                            ...x,
                                            title: updated.title,
                                            imageUrl:
                                              updated.images?.[0]?.originalSrc ??
                                              updated.image?.originalSrc ??
                                              x.imageUrl,
                                            variantIds: nextVIds,
                                            totalVariantsCount:
                                              updated.totalVariants ??
                                              nextVIds.length,
                                          }
                                        : x,
                                    ),
                                  );
                                }}
                              >
                                Edit
                              </Button>
                            )}
                            <Button
                              variant="plain"
                              icon={XIcon}
                              accessibilityLabel={`Remove ${item.title}`}
                              onClick={() =>
                                setBulkTargets((prev) =>
                                  prev.filter((x) => x.id !== item.id),
                                )
                              }
                            />
                          </InlineStack>
                        </InlineStack>
                      </Box>
                    );
                  })}
                </BlockStack>
              )}

              <Select
                label="Apply Discount To"
                options={[
                  { label: "Qualifying items only", value: "qualifying" },
                  { label: "Entire cart (all eligible items)", value: "all" },
                ]}
                value={appliesTo}
                onChange={(v) => setAppliesTo(v as "qualifying" | "all")}
              />

              <InlineStack align="space-between" blockAlign="center">
                <Text as="h3" variant="headingSm">
                  Volume Tiers
                </Text>
                <Button
                  onClick={() =>
                    setTiers((prev) => [
                      ...prev,
                      {
                        minQty: (prev[prev.length - 1]?.minQty ?? 0) + 5,
                        discount: Math.min(
                          100,
                          (prev[prev.length - 1]?.discount ?? 0) + 5,
                        ),
                      },
                    ])
                  }
                >
                  + Add Tier
                </Button>
              </InlineStack>

              {tiers.map((tier, idx) => (
                <InlineStack key={idx} gap="200" blockAlign="end">
                  <div style={{ flex: 1 }}>
                    <TextField
                      label="Minimum Quantity"
                      type="number"
                      min={1}
                      value={String(tier.minQty)}
                      onChange={(v) =>
                        setTiers((prev) =>
                          prev.map((t, i) =>
                            i === idx
                              ? { ...t, minQty: Math.max(1, parseInt(v, 10) || 1) }
                              : t,
                          ),
                        )
                      }
                      autoComplete="off"
                    />
                  </div>
                  <div style={{ flex: 1 }}>
                    <TextField
                      label="Discount %"
                      type="number"
                      suffix="%"
                      min={0.01}
                      max={100}
                      value={String(tier.discount)}
                      onChange={(v) =>
                        setTiers((prev) =>
                          prev.map((t, i) =>
                            i === idx
                              ? { ...t, discount: parseFloat(v) || 0 }
                              : t,
                          ),
                        )
                      }
                      autoComplete="off"
                    />
                  </div>
                  <Button
                    tone="critical"
                    variant="plain"
                    disabled={tiers.length <= 1}
                    onClick={() =>
                      setTiers((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    Remove
                  </Button>
                </InlineStack>
              ))}
            </BlockStack>
          )}

          {/* Native Shopify Amount Off Order (Total Spend) Builder */}
          {discountType === "total_spend" && (
            <BlockStack gap="400">
              <Box
                background="bg-surface-secondary"
                padding="300"
                borderRadius="200"
              >
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Discount value
                  </Text>
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <Select
                      label="Type"
                      options={[
                        { label: "Percentage (%)", value: "percentage" },
                        { label: `Fixed amount (${currencyCode})`, value: "fixed" },
                      ]}
                      value={amountType}
                      onChange={(v) =>
                        setAmountType(v as "percentage" | "fixed")
                      }
                    />
                    <TextField
                      label="Value"
                      type="number"
                      min={0.01}
                      max={amountType === "percentage" ? 100 : undefined}
                      step={0.01}
                      suffix={amountType === "percentage" ? "%" : currencyCode}
                      value={discountAmount}
                      onChange={setDiscountAmount}
                      autoComplete="off"
                    />
                  </InlineGrid>
                </BlockStack>
              </Box>

              <Box
                background="bg-surface-secondary"
                padding="300"
                borderRadius="200"
              >
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Minimum purchase requirements
                  </Text>
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <Select
                      label="Requirement"
                      options={[
                        { label: "Minimum purchase amount", value: "subtotal" },
                        { label: "Minimum quantity of items", value: "quantity" },
                        { label: "No minimum requirements", value: "none" },
                      ]}
                      value={minRequirementType}
                      onChange={(v) =>
                        setMinRequirementType(
                          v as "none" | "subtotal" | "quantity",
                        )
                      }
                    />
                    {minRequirementType === "subtotal" && (
                      <TextField
                        label={`Minimum purchase amount (${currencyCode})`}
                        type="number"
                        prefix={currencyCode}
                        min={0.01}
                        step={0.01}
                        value={threshold}
                        onChange={setThreshold}
                        helpText="Also powers your live Storefront Total Spend Progress Bar."
                        autoComplete="off"
                      />
                    )}
                    {minRequirementType === "quantity" && (
                      <TextField
                        label="Minimum quantity of items"
                        type="number"
                        min={1}
                        value={minQuantity}
                        onChange={setMinQuantity}
                        autoComplete="off"
                      />
                    )}
                  </InlineGrid>
                </BlockStack>
              </Box>

              <BlockStack gap="100">
                <Text as="p" variant="bodySm" fontWeight="semibold">
                  Purchase types
                </Text>
                <InlineStack gap="400">
                  <Checkbox
                    label="One-time purchase"
                    checked={appliesOnOneTimePurchase}
                    onChange={setAppliesOnOneTimePurchase}
                  />
                  <Checkbox
                    label="Subscription"
                    checked={appliesOnSubscription}
                    onChange={setAppliesOnSubscription}
                  />
                </InlineStack>
              </BlockStack>
            </BlockStack>
          )}

          {/* Free Gift Builder */}
          {discountType === "free_products" && (
            <BlockStack gap="300">
              <TextField
                label={`Minimum Spend Threshold (${currencyCode})`}
                type="number"
                prefix={currencyCode}
                value={threshold}
                onChange={setThreshold}
                autoComplete="off"
              />
              <InlineStack align="space-between" blockAlign="center">
                <Text as="span" variant="bodyMd">
                  Gift Product:{" "}
                  <strong>{giftTitle || "None selected"}</strong>
                </Text>
                <Button
                  onClick={async () => {
                    const picked = await pickResources("product", false);
                    const first = picked[0];
                    const firstVariant = first?.variants?.[0];
                    if (first && firstVariant) {
                      setGiftProductId(first.id);
                      setGiftVariantId(firstVariant.id);
                      setGiftTitle(
                        firstVariant.title &&
                          firstVariant.title !== "Default Title"
                          ? `${first.title} (${firstVariant.title})`
                          : first.title,
                      );
                      setGiftImageUrl(first.images?.[0]?.originalSrc ?? "");
                    }
                  }}
                >
                  Choose Free Gift Variant
                </Button>
              </InlineStack>
              <Checkbox
                label="Automatically add/remove free gift in shopper's cart via Theme App Extension"
                checked={autoAddToCart}
                onChange={setAutoAddToCart}
              />
            </BlockStack>
          )}

          {/* Native Shopify Free Shipping Builder */}
          {discountType === "free_shipping" && (
            <BlockStack gap="400">
              {/* COUNTRIES */}
              <Box
                background="bg-surface-secondary"
                padding="300"
                borderRadius="200"
              >
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Countries
                  </Text>
                  <Select
                    label="Destination"
                    options={[
                      { label: "All countries", value: "all" },
                      { label: "Selected countries", value: "countries" },
                    ]}
                    value={destinationType}
                    onChange={(v) =>
                      setDestinationType(v as "all" | "countries")
                    }
                  />
                  {destinationType === "countries" && (
                    <BlockStack gap="200">
                      <TextField
                        label="Country ISO codes (comma-separated)"
                        value={countryCodesInput}
                        onChange={setCountryCodesInput}
                        placeholder="US, CA, GB, AU"
                        helpText="Use 2-letter ISO country codes (e.g. US, CA, GB, AU, DE, FR)."
                        autoComplete="off"
                      />
                      <InlineStack gap="150" wrap>
                        {["US", "CA", "GB", "AU", "DE", "FR"].map((code) => {
                          const currentList = countryCodesInput
                            .split(/[,\s]+/)
                            .map((x) => x.trim().toUpperCase())
                            .filter(Boolean);
                          const has = currentList.includes(code);
                          return (
                            <Button
                              key={code}
                              size="micro"
                              pressed={has}
                              onClick={() => {
                                const next = has
                                  ? currentList.filter((x) => x !== code)
                                  : [...currentList, code];
                                setCountryCodesInput(next.join(", "));
                              }}
                            >
                              {code}
                            </Button>
                          );
                        })}
                      </InlineStack>
                    </BlockStack>
                  )}

                  <Divider />

                  <BlockStack gap="200">
                    <Text as="h3" variant="headingSm">
                      Shipping rates
                    </Text>
                    <Checkbox
                      label="Exclude shipping rates over a certain amount"
                      checked={hasMaxShippingPrice}
                      onChange={setHasMaxShippingPrice}
                    />
                    {hasMaxShippingPrice && (
                      <div style={{ maxWidth: 220 }}>
                        <TextField
                          label={`Maximum shipping rate (${currencyCode})`}
                          labelHidden
                          type="number"
                          prefix={currencyCode}
                          min={0.01}
                          step={0.01}
                          value={maximumShippingPrice}
                          onChange={setMaximumShippingPrice}
                          autoComplete="off"
                        />
                      </div>
                    )}
                  </BlockStack>
                </BlockStack>
              </Box>

              {/* MINIMUM PURCHASE REQUIREMENTS */}
              <Box
                background="bg-surface-secondary"
                padding="300"
                borderRadius="200"
              >
                <BlockStack gap="300">
                  <Text as="h3" variant="headingSm">
                    Minimum purchase requirements
                  </Text>
                  <InlineGrid columns={{ xs: 1, sm: 2 }} gap="300">
                    <Select
                      label="Requirement"
                      options={[
                        { label: "Minimum purchase amount", value: "subtotal" },
                        { label: "Minimum quantity of items", value: "quantity" },
                        { label: "No minimum requirements", value: "none" },
                      ]}
                      value={minRequirementType}
                      onChange={(v) =>
                        setMinRequirementType(
                          v as "none" | "subtotal" | "quantity",
                        )
                      }
                    />
                    {minRequirementType === "subtotal" && (
                      <TextField
                        label={`Minimum purchase amount (${currencyCode})`}
                        type="number"
                        prefix={currencyCode}
                        min={0.01}
                        step={0.01}
                        value={threshold}
                        onChange={setThreshold}
                        helpText="Also powers your live Storefront Free Shipping Progress Bar."
                        autoComplete="off"
                      />
                    )}
                    {minRequirementType === "quantity" && (
                      <TextField
                        label="Minimum quantity of items"
                        type="number"
                        min={1}
                        value={minQuantity}
                        onChange={setMinQuantity}
                        autoComplete="off"
                      />
                    )}
                  </InlineGrid>
                </BlockStack>
              </Box>

              {/* PURCHASE TYPES */}
              <BlockStack gap="100">
                <Text as="p" variant="bodySm" fontWeight="semibold">
                  Purchase types
                </Text>
                <InlineStack gap="400">
                  <Checkbox
                    label="One-time purchase"
                    checked={appliesOnOneTimePurchase}
                    onChange={setAppliesOnOneTimePurchase}
                  />
                  <Checkbox
                    label="Subscription"
                    checked={appliesOnSubscription}
                    onChange={setAppliesOnSubscription}
                  />
                </InlineStack>
              </BlockStack>
            </BlockStack>
          )}

          {/* Bundle Builder */}
          {discountType === "bundle" && (
            <BlockStack gap="300">
              <InlineStack align="space-between" blockAlign="center">
                <Text as="h3" variant="headingSm">
                  Bundle Products ({bundleItems.length})
                </Text>
                <Button
                  onClick={async () => {
                    const picked = await pickResources("product", true);
                    setBundleItems((prev) => [
                      ...prev,
                      ...picked
                        .filter((p) => !prev.some((x) => x.productId === p.id))
                        .map((p) => ({
                          productId: p.id,
                          variantId: p.variants?.[0]?.id,
                          title: p.title,
                          imageUrl: p.images?.[0]?.originalSrc ?? "",
                          qty: 1,
                          regularPrice: parseFloat(
                            p.variants?.[0]?.price || "0",
                          ),
                        })),
                    ]);
                  }}
                >
                  Add Bundle Products
                </Button>
              </InlineStack>
              {bundleItems.map((item, idx) => (
                <InlineStack
                  key={item.productId}
                  align="space-between"
                  blockAlign="center"
                >
                  <Text as="span" variant="bodyMd">
                    {item.title}
                  </Text>
                  <InlineStack gap="200" blockAlign="center">
                    <div style={{ width: 90 }}>
                      <TextField
                        label="Qty"
                        labelHidden
                        type="number"
                        min={1}
                        prefix="Qty"
                        value={String(item.qty)}
                        onChange={(v) =>
                          setBundleItems((prev) =>
                            prev.map((x, i) =>
                              i === idx
                                ? { ...x, qty: Math.max(1, parseInt(v, 10) || 1) }
                                : x,
                            ),
                          )
                        }
                        autoComplete="off"
                      />
                    </div>
                    <Button
                      tone="critical"
                      variant="plain"
                      onClick={() =>
                        setBundleItems((prev) => prev.filter((_, i) => i !== idx))
                      }
                    >
                      Remove
                    </Button>
                  </InlineStack>
                </InlineStack>
              ))}
              <InlineGrid columns={2} gap="300">
                <Select
                  label="Bundle Pricing Mode"
                  options={[
                    { label: "Percentage off bundle (%)", value: "percentage" },
                    { label: `Fixed total bundle price (${currencyCode})`, value: "fixed_price" },
                    { label: `Fixed amount off (${currencyCode})`, value: "fixed_off" },
                  ]}
                  value={bundlePricingMode}
                  onChange={(v) =>
                    setBundlePricingMode(
                      v as "percentage" | "fixed_price" | "fixed_off",
                    )
                  }
                />
                <TextField
                  label="Discount / Bundle Value"
                  type="number"
                  suffix={bundlePricingMode === "percentage" ? "%" : currencyCode}
                  value={bundleDiscountValue}
                  onChange={setBundleDiscountValue}
                  autoComplete="off"
                />
              </InlineGrid>
            </BlockStack>
          )}

          {/* Exclusions for Bulk / Free Gift */}
          {["bulk_discount", "free_products"].includes(
            discountType,
          ) && (
            <>
              <Divider />
              <BlockStack gap="200">
                <InlineStack align="space-between" blockAlign="center">
                  <Text as="h3" variant="headingSm">
                    Exclusions (Optional)
                  </Text>
                  <InlineStack gap="200">
                    <Button
                      size="slim"
                      onClick={async () => {
                        const picked = await pickResources("product", true);
                        setExcludedProducts((prev) => [
                          ...prev,
                          ...picked
                            .filter((p) => !prev.some((x) => x.id === p.id))
                            .map((p) => ({ id: p.id, title: p.title })),
                        ]);
                      }}
                    >
                      Exclude Products
                    </Button>
                    <Button
                      size="slim"
                      onClick={async () => {
                        const picked = await pickResources("collection", true);
                        setExcludedCollections((prev) => [
                          ...prev,
                          ...picked
                            .filter((c) => !prev.some((x) => x.id === c.id))
                            .map((c) => ({ id: c.id, title: c.title })),
                        ]);
                      }}
                    >
                      Exclude Collections
                    </Button>
                  </InlineStack>
                </InlineStack>
                <InlineStack gap="150" wrap>
                  {excludedProducts.map((p) => (
                    <Tag
                      key={p.id}
                      onRemove={() =>
                        setExcludedProducts((prev) =>
                          prev.filter((x) => x.id !== p.id),
                        )
                      }
                    >
                      Product: {p.title}
                    </Tag>
                  ))}
                  {excludedCollections.map((c) => (
                    <Tag
                      key={c.id}
                      onRemove={() =>
                        setExcludedCollections((prev) =>
                          prev.filter((x) => x.id !== c.id),
                        )
                      }
                    >
                      Collection: {c.title}
                    </Tag>
                  ))}
                </InlineStack>
              </BlockStack>
            </>
          )}

          <Divider />

          <TextField
            label="Optional Storefront Notice / Checkout Message"
            value={notice}
            onChange={setNotice}
            autoComplete="off"
            placeholder="Displayed on product/cart widgets when active"
          />

          <Box>
            <Text as="p" variant="bodySm" fontWeight="semibold">
              Native Shopify Discount Combinations
            </Text>
            <InlineStack gap="400">
              <Checkbox
                label="Combine with product discounts"
                checked={combinesProduct}
                onChange={setCombinesProduct}
              />
              <Checkbox
                label="Combine with order discounts"
                checked={combinesOrder}
                onChange={setCombinesOrder}
              />
              {discountType !== "free_shipping" && (
                <Checkbox
                  label="Combine with shipping discounts"
                  checked={combinesShipping}
                  onChange={setCombinesShipping}
                />
              )}
            </InlineStack>
          </Box>
        </BlockStack>
      </Modal.Section>
    </Modal>
  );
}
