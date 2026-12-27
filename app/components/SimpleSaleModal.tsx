import { useEffect, useMemo, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import {
  Banner,
  BlockStack,
  Box,
  Button,
  ButtonGroup,
  Divider,
  InlineGrid,
  InlineStack,
  Modal,
  Select,
  Text,
  TextField,
  Thumbnail,
} from "@shopify/polaris";
import { XIcon } from "@shopify/polaris-icons";
import { findCampaignConflicts } from "../lib/conflicts";
import type {
  CampaignDTO,
  DiscountMethod,
  SidekickPrefill,
  SimpleSaleItemInput,
} from "../lib/types";
import { DiscountMethodSection } from "./DiscountMethodSection";

interface SimpleSaleModalProps {
  open: boolean;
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

type ViewMode = "auto" | "flat" | "grouped";
type PriceFilter = "all" | "discounted" | "needs_price" | "warning";

function toDatetimeLocalValue(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function classifyItemPrice(item: SimpleSaleItemInput): {
  isDiscounted: boolean;
  needsPrice: boolean;
  hasWarning: boolean;
  pctOff: number;
} {
  const reg = Number(item.regularPrice || 0);
  const sale = Number(item.salePrice || 0);
  const hasWarning = sale <= 0 || (reg > 0 && sale > reg);
  const isDiscounted = !hasWarning && reg > 0 && sale < reg;
  const needsPrice = !hasWarning && (reg <= 0 || Math.abs(sale - reg) < 0.005);
  const pctOff = isDiscounted ? Math.round(((reg - sale) / reg) * 100) : 0;
  return { isDiscounted, needsPrice, hasWarning, pctOff };
}

export function SimpleSaleModal({
  open,
  editingCampaign,
  allCampaigns = [],
  sidekickPrefill,
  defaultStartIso,
  defaultEndIso,
  currencyCode,
  onClose,
  onSaved,
  onDelete,
}: SimpleSaleModalProps) {
  const shopify = useAppBridge();

  const [name, setName] = useState("");
  const [startsAt, setStartsAt] = useState("");
  const [endsAt, setEndsAt] = useState("");
  const [items, setItems] = useState<SimpleSaleItemInput[]>([]);
  const [collectionTitles, setCollectionTitles] = useState<Record<string, string>>(
    {},
  );

  // Delivery mode, Method (Automatic vs Code) & bulk price tool
  const [deliveryMode, setDeliveryMode] = useState<
    "native_discount" | "catalog_price"
  >("native_discount");
  const [discountMethod, setDiscountMethod] =
    useState<DiscountMethod>("automatic");
  const [discountCode, setDiscountCode] = useState("");
  const [hasUsageLimit, setHasUsageLimit] = useState(false);
  const [usageLimit, setUsageLimit] = useState("100");
  const [appliesOncePerCustomer, setAppliesOncePerCustomer] = useState(false);
  const [bulkMode, setBulkMode] = useState<
    "percentage" | "fixed_off" | "set_price"
  >("percentage");
  const [bulkValue, setBulkValue] = useState("20");

  // WooCommerce-style Expand, Group (Auto/Flat/Grouped), Quick Search, and Status Filters
  const [expandedLayout, setExpandedLayout] = useState(false);
  const [viewMode, setViewMode] = useState<ViewMode>("auto");
  const [quickSearch, setQuickSearch] = useState("");
  const [priceFilter, setPriceFilter] = useState<PriceFilter>("all");
  const [collapsedKeys, setCollapsedKeys] = useState<Record<string, boolean>>({});

  const [saving, setSaving] = useState(false);
  const [loadingCollection, setLoadingCollection] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const liveConflicts = useMemo(() => {
    if (!startsAt || !endsAt || allCampaigns.length === 0) return [];
    return findCampaignConflicts(
      {
        id: editingCampaign?.id,
        discountType: "simple",
        startsAt,
        endsAt,
        productIds: Array.from(new Set(items.map((i) => i.productId))),
        collectionIds: Array.from(
          new Set(
            items
              .map((i) => i.collectionId)
              .filter((cid): cid is string => Boolean(cid)),
          ),
        ),
        deliveryMode,
        combinesWithProductDiscounts: true,
        combinesWithOrderDiscounts: true,
        combinesWithShippingDiscounts: true,
      },
      allCampaigns,
    );
  }, [startsAt, endsAt, items, deliveryMode, editingCampaign?.id, allCampaigns]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setQuickSearch("");
    setPriceFilter("all");
    setCollapsedKeys({});

    if (editingCampaign) {
      const cfg = (editingCampaign.config ?? {}) as Record<string, unknown>;
      const savedColTitles =
        (cfg.collectionTitles as Record<string, string> | undefined) ?? {};
      setCollectionTitles(savedColTitles);
      setName(editingCampaign.name);
      setStartsAt(toDatetimeLocalValue(editingCampaign.startsAt));
      setEndsAt(toDatetimeLocalValue(editingCampaign.endsAt));
      const hydratedItems = (editingCampaign.items ?? []).map((i) => ({
        ...i,
        collectionTitle:
          i.collectionTitle ||
          (i.collectionId ? savedColTitles[i.collectionId] : undefined),
      }));
      setItems(hydratedItems);

      // Backfill primary Shopify Collection for any existing items missing collectionId
      const missingColProductIds = Array.from(
        new Set(
          hydratedItems
            .filter((i) => !i.collectionId)
            .map((i) => i.productId),
        ),
      );
      if (missingColProductIds.length > 0) {
        fetch("/api/campaigns", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            intent: "resolve_product_collections",
            productIds: missingColProductIds,
          }),
        })
          .then((r) => r.json())
          .then(
            (resData: {
              ok: boolean;
              collectionsByProduct?: Record<
                string,
                { collectionId: string; collectionTitle: string }
              >;
            }) => {
              const map = resData.collectionsByProduct;
              if (!resData.ok || !map) return;
              const updates: Record<string, string> = {};
              for (const entry of Object.values(map)) {
                updates[entry.collectionId] = entry.collectionTitle;
              }
              if (Object.keys(updates).length > 0) {
                setCollectionTitles((prev) => ({ ...prev, ...updates }));
                setItems((prev) =>
                  prev.map((item) => {
                    if (item.collectionId) return item;
                    const resolved = map[item.productId];
                    return resolved
                      ? {
                          ...item,
                          collectionId: resolved.collectionId,
                          collectionTitle: resolved.collectionTitle,
                        }
                      : item;
                  }),
                );
              }
            },
          )
          .catch(() => {});
      }
      setDeliveryMode(
        cfg.deliveryMode === "catalog_price"
          ? "catalog_price"
          : "native_discount",
      );
      setDiscountMethod(cfg.discountMethod === "code" ? "code" : "automatic");
      setDiscountCode(String(cfg.discountCode ?? ""));
      const uLim = cfg.usageLimit;
      setHasUsageLimit(Boolean(uLim && Number(uLim) > 0));
      setUsageLimit(String(uLim && Number(uLim) > 0 ? uLim : 100));
      setAppliesOncePerCustomer(Boolean(cfg.appliesOncePerCustomer));
      if (
        cfg.discountMode === "percentage" ||
        cfg.discountMode === "fixed_off" ||
        cfg.discountMode === "set_price"
      ) {
        setBulkMode(cfg.discountMode);
      }
      if (cfg.discountValue !== undefined) {
        setBulkValue(String(cfg.discountValue));
      }
    } else {
      setName("Amount Off Products");
      setStartsAt(toDatetimeLocalValue(defaultStartIso));
      setEndsAt(toDatetimeLocalValue(defaultEndIso));
      setItems([]);
      setCollectionTitles({});
      setDeliveryMode("native_discount");
      setDiscountMethod("automatic");
      setDiscountCode("");
      setHasUsageLimit(false);
      setUsageLimit("100");
      setAppliesOncePerCustomer(false);
      setBulkMode("percentage");
      setBulkValue("20");
    }

    // Apply Shopify Sidekick suggested overrides (dates, title, discount amount, method/code)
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
        setBulkMode(
          sidekickPrefill.discountMode === "fixed" ? "fixed_off" : "percentage",
        );
      }
      if (sidekickPrefill.discountValue !== undefined) {
        setBulkValue(String(sidekickPrefill.discountValue));
      }
    }
  }, [open, editingCampaign, sidekickPrefill, defaultStartIso, defaultEndIso]);

  const computeSalePriceFor = (
    regularPrice: number,
    mode: "percentage" | "fixed_off" | "set_price",
    valRaw: string,
  ): number => {
    const val = parseFloat(valRaw);
    if (Number.isNaN(val) || val < 0) return regularPrice;
    let next = regularPrice;
    if (mode === "percentage") {
      next = regularPrice * (1 - Math.min(100, val) / 100);
    } else if (mode === "fixed_off") {
      next = Math.max(0, regularPrice - val);
    } else {
      next = Math.max(0, val);
    }
    return Math.round(next * 100) / 100;
  };

  const computeSalePrice = (regularPrice: number): number =>
    computeSalePriceFor(regularPrice, bulkMode, bulkValue);

  const handleNativeDiscountChange = (
    nextMode: "percentage" | "fixed_off" | "set_price",
    nextValue: string,
  ) => {
    setBulkMode(nextMode);
    setBulkValue(nextValue);
    if (deliveryMode === "native_discount") {
      setItems((prev) =>
        prev.map((item) => ({
          ...item,
          salePrice: computeSalePriceFor(item.regularPrice, nextMode, nextValue),
        })),
      );
    }
  };

  const handlePickProducts = async () => {
    try {
      const selected = await shopify.resourcePicker({
        type: "product",
        multiple: true,
        filter: { variants: true },
      });
      if (!selected || selected.length === 0) return;

      const existingIds = new Set(items.map((i) => i.variantId));
      const additions: SimpleSaleItemInput[] = [];

      for (const prod of selected as Array<{
        id: string;
        title: string;
        images?: Array<{ originalSrc?: string }>;
        variants?: Array<{
          id: string;
          title?: string;
          sku?: string;
          price?: string;
        }>;
      }>) {
        const imageUrl = prod.images?.[0]?.originalSrc ?? "";
        for (const v of prod.variants ?? []) {
          if (existingIds.has(v.id)) continue;
          existingIds.add(v.id);
          const reg = parseFloat(v.price || "0");
          additions.push({
            productId: prod.id,
            variantId: v.id,
            productTitle: prod.title,
            variantTitle: v.title === "Default Title" ? "" : (v.title ?? ""),
            sku: v.sku ?? "",
            imageUrl,
            regularPrice: reg,
            salePrice: computeSalePrice(reg),
          });
        }
      }

      setItems((prev) => [...prev, ...additions]);

      // Automatically resolve each product's primary Shopify Collection so Grouped view
      // and quick search group individual products by Collection too!
      const uniqueProductIds = Array.from(
        new Set(additions.map((a) => a.productId)),
      );
      if (uniqueProductIds.length > 0) {
        fetch("/api/campaigns", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            intent: "resolve_product_collections",
            productIds: uniqueProductIds,
          }),
        })
          .then((r) => r.json())
          .then(
            (data: {
              ok: boolean;
              collectionsByProduct?: Record<
                string,
                { collectionId: string; collectionTitle: string }
              >;
            }) => {
              const map = data.collectionsByProduct;
              if (!data.ok || !map) return;
              const titleUpdates: Record<string, string> = {};
              for (const entry of Object.values(map)) {
                titleUpdates[entry.collectionId] = entry.collectionTitle;
              }
              if (Object.keys(titleUpdates).length > 0) {
                setCollectionTitles((prev) => ({ ...prev, ...titleUpdates }));
                setItems((prev) =>
                  prev.map((item) => {
                    if (item.collectionId) return item;
                    const resolved = map[item.productId];
                    if (!resolved) return item;
                    return {
                      ...item,
                      collectionId: resolved.collectionId,
                      collectionTitle: resolved.collectionTitle,
                    };
                  }),
                );
              }
            },
          )
          .catch(() => {});
      }
    } catch (err) {
      console.error("Resource picker error:", err);
    }
  };

  const handlePickCollections = async () => {
    try {
      const selected = await shopify.resourcePicker({
        type: "collection",
        multiple: true,
      });
      if (!selected || selected.length === 0) return;

      setLoadingCollection(true);
      const pickedCols = selected as Array<{ id: string; title: string }>;
      const titleMap: Record<string, string> = {};
      for (const c of pickedCols) titleMap[c.id] = c.title;
      setCollectionTitles((prev) => ({ ...prev, ...titleMap }));

      const collectionIds = pickedCols.map((c) => c.id);
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "expand_collections", collectionIds }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        items?: SimpleSaleItemInput[];
      };

      if (data.ok && data.items) {
        const existingIds = new Set(items.map((i) => i.variantId));
        const additions = data.items
          .filter((i) => !existingIds.has(i.variantId))
          .map((i) => ({
            ...i,
            collectionTitle:
              i.collectionTitle ||
              (i.collectionId ? titleMap[i.collectionId] : undefined),
            salePrice: computeSalePrice(i.regularPrice),
          }));
        setItems((prev) => [...prev, ...additions]);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to expand collection",
      );
    } finally {
      setLoadingCollection(false);
    }
  };

  const applyBulkPrice = () => {
    const val = parseFloat(bulkValue);
    if (Number.isNaN(val) || val < 0) return;
    setItems((prev) =>
      prev.map((item) => {
        let next = item.regularPrice;
        if (bulkMode === "percentage") {
          next = item.regularPrice * (1 - Math.min(100, val) / 100);
        } else if (bulkMode === "fixed_off") {
          next = Math.max(0, item.regularPrice - val);
        } else {
          next = Math.max(0, val);
        }
        return { ...item, salePrice: Math.round(next * 100) / 100 };
      }),
    );
  };

  const updateItemPrice = (variantId: string, rawVal: string) => {
    const parsed = parseFloat(rawVal);
    setItems((prev) =>
      prev.map((i) =>
        i.variantId === variantId
          ? { ...i, salePrice: Number.isNaN(parsed) ? 0 : parsed }
          : i,
      ),
    );
  };

  const removeItem = (variantId: string) => {
    setItems((prev) => prev.filter((i) => i.variantId !== variantId));
  };

  const removeItemsByVariantIds = (variantIds: string[]) => {
    const idSet = new Set(variantIds);
    setItems((prev) => prev.filter((i) => !idSet.has(i.variantId)));
  };

  // Status pill counts across all items
  const statusCounts = useMemo(() => {
    let discounted = 0;
    let needsPrice = 0;
    let warning = 0;
    for (const item of items) {
      const c = classifyItemPrice(item);
      if (c.isDiscounted) discounted += 1;
      if (c.needsPrice) needsPrice += 1;
      if (c.hasWarning) warning += 1;
    }
    return { all: items.length, discounted, needsPrice, warning };
  }, [items]);

  // Filtered items matching quick search + status pill
  const filteredItems = useMemo(() => {
    const q = quickSearch.trim().toLowerCase();
    return items.filter((item) => {
      const c = classifyItemPrice(item);
      if (priceFilter === "discounted" && !c.isDiscounted) return false;
      if (priceFilter === "needs_price" && !c.needsPrice) return false;
      if (priceFilter === "warning" && !c.hasWarning) return false;

      if (q) {
        const colName =
          item.collectionTitle ||
          (item.collectionId ? collectionTitles[item.collectionId] : "") ||
          "";
        return (
          item.productTitle.toLowerCase().includes(q) ||
          (item.variantTitle ?? "").toLowerCase().includes(q) ||
          (item.sku ?? "").toLowerCase().includes(q) ||
          colName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [items, quickSearch, priceFilter, collectionTitles]);

  // Determine whether Auto resolves to Grouped (multi-variant products, collections, or 5+ items)
  const effectiveGrouped = useMemo(() => {
    if (viewMode === "grouped") return true;
    if (viewMode === "flat") return false;
    if (items.length >= 5) return true;
    const prodCounts = new Map<string, number>();
    let hasCollections = false;
    for (const i of items) {
      if (i.collectionId) hasCollections = true;
      prodCounts.set(i.productId, (prodCounts.get(i.productId) ?? 0) + 1);
    }
    return hasCollections || Array.from(prodCounts.values()).some((n) => n > 1);
  }, [viewMode, items]);

  // Build 2-level hierarchy: Collection -> Parent Product (Variations) -> Variants
  const groupedTree = useMemo(() => {
    const colGroups = new Map<
      string,
      {
        colKey: string;
        colLabel: string;
        products: Map<
          string,
          {
            prodKey: string;
            productId: string;
            productTitle: string;
            imageUrl: string;
            variants: SimpleSaleItemInput[];
          }
        >;
      }
    >();

    for (const item of filteredItems) {
      const colKey = item.collectionId || "__individual__";
      const colLabel = item.collectionId
        ? item.collectionTitle ||
          collectionTitles[item.collectionId] ||
          "Collection"
        : "Individual Products";

      let colGroup = colGroups.get(colKey);
      if (!colGroup) {
        colGroup = { colKey, colLabel, products: new Map() };
        colGroups.set(colKey, colGroup);
      }

      const prodKey = `${colKey}::${item.productId}`;
      let prodGroup = colGroup.products.get(prodKey);
      if (!prodGroup) {
        prodGroup = {
          prodKey,
          productId: item.productId,
          productTitle: item.productTitle,
          imageUrl: item.imageUrl ?? "",
          variants: [],
        };
        colGroup.products.set(prodKey, prodGroup);
      }
      prodGroup.variants.push(item);
    }

    return Array.from(colGroups.values()).map((cg) => ({
      ...cg,
      productsList: Array.from(cg.products.values()),
      totalItems: Array.from(cg.products.values()).reduce(
        (sum, p) => sum + p.variants.length,
        0,
      ),
    }));
  }, [filteredItems, collectionTitles]);

  const toggleCollapse = (key: string) => {
    setCollapsedKeys((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const handleExpandAll = () => setCollapsedKeys({});

  const handleCollapseAll = () => {
    const next: Record<string, boolean> = {};
    for (const col of groupedTree) {
      next[`col:${col.colKey}`] = true;
      for (const prod of col.productsList) {
        if (prod.variants.length > 1) {
          next[`prod:${prod.prodKey}`] = true;
        }
      }
    }
    setCollapsedKeys(next);
  };

  const handleSave = async () => {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "save",
          campaign: {
            id: editingCampaign?.id,
            name,
            discountType: editingCampaign?.discountType || "simple",
            startsAt: new Date(startsAt).toISOString(),
            endsAt: new Date(endsAt).toISOString(),
            config: {
              deliveryMode,
              discountMethod,
              discountCode:
                discountMethod === "code" ? discountCode.trim() : "",
              usageLimit:
                discountMethod === "code" && hasUsageLimit
                  ? Math.max(1, parseInt(usageLimit, 10) || 1)
                  : null,
              appliesOncePerCustomer:
                discountMethod === "code" ? appliesOncePerCustomer : false,
              discountMode: bulkMode,
              discountValue: parseFloat(bulkValue) || 0,
              collectionTitles,
            },
            items,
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
          `Server returned an unexpected error (HTTP ${res.status}). If you just updated the app schema, restart \`npm run dev\`.`,
        );
        return;
      }
      if (!data.ok) {
        setError(data.error || "Failed to save sale.");
      } else if (data.warnings && data.warnings.length > 0) {
        onSaved(data.campaign?.id ?? editingCampaign?.id);
        setError(
          `Saved to calendar, but Shopify reported: ${data.warnings.join(" | ")}`,
        );
      } else {
        shopify.toast.show(
          editingCampaign
            ? "Sale updated & synced to Shopify!"
            : "Sale scheduled & synced to Shopify!",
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

  const renderVariantRow = (item: SimpleSaleItemInput, indented = false) => {
    const info = classifyItemPrice(item);
    return (
      <Box
        key={item.variantId}
        padding="200"
        borderColor="border"
        borderWidth="025"
        borderRadius="200"
        background="bg-surface"
      >
        <InlineStack align="space-between" blockAlign="center" gap="300">
          <InlineStack gap="300" blockAlign="center">
            {!indented && (
              <Thumbnail
                source={
                  item.imageUrl ||
                  "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_small.png"
                }
                alt={item.productTitle}
                size="small"
              />
            )}
            <BlockStack gap="050">
              <Text as="span" variant="bodyMd" fontWeight="semibold">
                {indented
                  ? item.variantTitle || item.productTitle
                  : item.productTitle}
              </Text>
              <Text as="span" variant="bodySm" tone="subdued">
                {!indented && item.variantTitle ? `${item.variantTitle} · ` : ""}
                Reg: {currencyCode} {item.regularPrice.toFixed(2)}
                {item.sku ? ` · SKU: ${item.sku}` : ""}
              </Text>
            </BlockStack>
          </InlineStack>

          <InlineStack gap="200" blockAlign="center">
            {info.hasWarning ? (
              <span className="wss-discount-warn-pill">Check Price</span>
            ) : info.isDiscounted ? (
              <span className="wss-discount-pct-pill">-{info.pctOff}%</span>
            ) : null}
            {deliveryMode === "catalog_price" ? (
              <div style={{ width: 115 }}>
                <TextField
                  label="Sale price"
                  labelHidden
                  prefix={currencyCode}
                  type="number"
                  step={0.01}
                  value={String(item.salePrice)}
                  onChange={(val) => updateItemPrice(item.variantId, val)}
                  autoComplete="off"
                />
              </div>
            ) : (
              <Text as="span" variant="bodyMd" fontWeight="semibold" tone="success">
                {currencyCode} {item.salePrice.toFixed(2)}
              </Text>
            )}
            <Button
              variant="plain"
              icon={XIcon}
              accessibilityLabel={`Remove ${item.productTitle}`}
              onClick={() => removeItem(item.variantId)}
            />
          </InlineStack>
        </InlineStack>
      </Box>
    );
  };

  const settingsColumn = (
    <BlockStack gap="400">
      <TextField
        label="Campaign Name"
        value={name}
        onChange={setName}
        autoComplete="off"
        placeholder="e.g., Spring Flash Sale"
      />

      <Select
        label="Discount Engine"
        options={[
          {
            label:
              "Shopify Native Discount — Amount off products (Recommended · Shows in Shopify Discounts)",
            value: "native_discount",
          },
          {
            label:
              "Catalog Compare-At Sale Prices (Mutates variant price & compare-at price on storefront)",
            value: "catalog_price",
          },
        ]}
        value={deliveryMode}
        onChange={(v) => {
          const nextEngine = v as "native_discount" | "catalog_price";
          setDeliveryMode(nextEngine);
          if (nextEngine === "native_discount") {
            const safeMode = bulkMode === "set_price" ? "percentage" : bulkMode;
            setBulkMode(safeMode);
            setItems((prev) =>
              prev.map((item) => ({
                ...item,
                salePrice: computeSalePriceFor(
                  item.regularPrice,
                  safeMode,
                  bulkValue,
                ),
              })),
            );
          }
        }}
        helpText={
          deliveryMode === "native_discount"
            ? "Creates a real Shopify Discount inside Shopify Admin → Discounts that starts & stops automatically."
            : "Snapshots original prices and writes strike-through compare-at sale prices to your catalog while active."
        }
      />

      {deliveryMode === "native_discount" && (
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
      )}

      <InlineGrid columns={2} gap="300">
        <label style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Text as="span" variant="bodyMd">
            Start Date &amp; Time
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
            End Date &amp; Time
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

      {(deliveryMode === "native_discount" || items.length > 0) && (
        <Box
          background="bg-surface-secondary"
          padding="300"
          borderRadius="200"
        >
          <InlineStack gap="200" blockAlign="end" wrap={false}>
            <div style={{ flex: 1 }}>
              <Select
                label={
                  deliveryMode === "native_discount"
                    ? "Discount Value"
                    : "Bulk Update Sale Prices"
                }
                options={
                  deliveryMode === "native_discount"
                    ? [
                        { label: "Percentage off (%)", value: "percentage" },
                        {
                          label: `Fixed amount off (${currencyCode})`,
                          value: "fixed_off",
                        },
                      ]
                    : [
                        { label: "Percentage off (%)", value: "percentage" },
                        {
                          label: `Fixed amount off (${currencyCode})`,
                          value: "fixed_off",
                        },
                        {
                          label: `Set exact sale price (${currencyCode})`,
                          value: "set_price",
                        },
                      ]
                }
                value={
                  deliveryMode === "native_discount" && bulkMode === "set_price"
                    ? "percentage"
                    : bulkMode
                }
                onChange={(v) =>
                  handleNativeDiscountChange(
                    v as "percentage" | "fixed_off" | "set_price",
                    bulkValue,
                  )
                }
              />
            </div>
            <div style={{ width: 120 }}>
              <TextField
                label="Value"
                type="number"
                prefix={bulkMode === "fixed_off" ? currencyCode : undefined}
                suffix={bulkMode === "percentage" ? "%" : undefined}
                value={bulkValue}
                onChange={(val) => handleNativeDiscountChange(bulkMode, val)}
                autoComplete="off"
              />
            </div>
            {deliveryMode === "catalog_price" && (
              <Button onClick={applyBulkPrice} variant="primary">
                Apply to All
              </Button>
            )}
          </InlineStack>
        </Box>
      )}
    </BlockStack>
  );

  const productsColumn = (
    <BlockStack gap="300">
      <InlineStack align="space-between" blockAlign="center" wrap>
        <Text as="h3" variant="headingSm">
          Products &amp; Variants ({items.length})
        </Text>
        <InlineStack gap="200" blockAlign="center" wrap>
          <ButtonGroup variant="segmented">
            <Button
              size="micro"
              pressed={viewMode === "auto"}
              onClick={() => setViewMode("auto")}
            >
              Auto
            </Button>
            <Button
              size="micro"
              pressed={viewMode === "flat"}
              onClick={() => setViewMode("flat")}
            >
              Flat
            </Button>
            <Button
              size="micro"
              pressed={viewMode === "grouped"}
              onClick={() => setViewMode("grouped")}
            >
              Grouped
            </Button>
          </ButtonGroup>
          <Button size="slim" onClick={handlePickProducts}>
            Add Products
          </Button>
          <Button
            size="slim"
            onClick={handlePickCollections}
            loading={loadingCollection}
          >
            Add Collection
          </Button>
        </InlineStack>
      </InlineStack>

      {/* Filter Toolbar (Quick Search + Status Pills + Expand/Collapse All) */}
      {items.length > 0 && (
        <Box
          background="bg-surface-secondary"
          padding="300"
          borderRadius="200"
        >
          <BlockStack gap="200">
            <TextField
              label="Filter products in this sale"
              labelHidden
              placeholder="Filter products by title, variant, SKU, or collection…"
              value={quickSearch}
              onChange={setQuickSearch}
              clearButton
              onClearButtonClick={() => setQuickSearch("")}
              autoComplete="off"
            />
            <InlineStack align="space-between" blockAlign="center" gap="300" wrap>
              <div className="wss-sale-pills">
                <button
                  type="button"
                  className={`wss-sale-pill ${priceFilter === "all" ? "active" : ""}`}
                  onClick={() => setPriceFilter("all")}
                >
                  All{" "}
                  <span className="wss-sale-pill-count">{statusCounts.all}</span>
                </button>
                <button
                  type="button"
                  className={`wss-sale-pill ${priceFilter === "discounted" ? "active" : ""}`}
                  onClick={() => setPriceFilter("discounted")}
                >
                  Discounted{" "}
                  <span className="wss-sale-pill-count">
                    {statusCounts.discounted}
                  </span>
                </button>
                <button
                  type="button"
                  className={`wss-sale-pill ${priceFilter === "needs_price" ? "active" : ""}`}
                  onClick={() => setPriceFilter("needs_price")}
                >
                  Needs Price{" "}
                  <span className="wss-sale-pill-count">
                    {statusCounts.needsPrice}
                  </span>
                </button>
                <button
                  type="button"
                  className={`wss-sale-pill warning ${priceFilter === "warning" ? "active" : ""}`}
                  onClick={() => setPriceFilter("warning")}
                >
                  Price Warning{" "}
                  <span className="wss-sale-pill-count">
                    {statusCounts.warning}
                  </span>
                </button>
              </div>

              {effectiveGrouped && (
                <div style={{ marginLeft: "auto", display: "flex", gap: 8 }}>
                  <Button size="micro" onClick={handleExpandAll}>
                    Expand All
                  </Button>
                  <Button size="micro" onClick={handleCollapseAll}>
                    Collapse All
                  </Button>
                </div>
              )}
            </InlineStack>
          </BlockStack>
        </Box>
      )}

      {items.length === 0 ? (
        <Box
          padding="500"
          background="bg-surface-secondary"
          borderRadius="200"
        >
          <Text as="p" alignment="center" tone="subdued">
            Use &ldquo;Add Products&rdquo; or &ldquo;Add Collection&rdquo; to
            choose items via Shopify&apos;s native picker.
          </Text>
        </Box>
      ) : filteredItems.length === 0 ? (
        <Box
          padding="400"
          background="bg-surface-secondary"
          borderRadius="200"
        >
          <Text as="p" alignment="center" tone="subdued">
            No products in this sale match your current filter.
          </Text>
        </Box>
      ) : (
        <div
          style={{
            maxHeight: expandedLayout ? 460 : 320,
            overflowY: "auto",
            paddingRight: 2,
          }}
        >
          {!effectiveGrouped ? (
            <BlockStack gap="200">
              {filteredItems.map((item) => renderVariantRow(item, false))}
            </BlockStack>
          ) : (
            <BlockStack gap="300">
              {groupedTree.map((col) => {
                const colCollapsed = Boolean(collapsedKeys[`col:${col.colKey}`]);
                return (
                  <div key={col.colKey} className="wss-group-box">
                    <div className="wss-group-header">
                      <button
                        type="button"
                        className="wss-group-toggle"
                        onClick={() => toggleCollapse(`col:${col.colKey}`)}
                      >
                        <InlineStack gap="200" blockAlign="center">
                          <span style={{ fontSize: 11, color: "#6b7280" }}>
                            {colCollapsed ? "▶" : "▼"}
                          </span>
                          <Text as="span" variant="bodyMd" fontWeight="semibold">
                            {col.colLabel}
                          </Text>
                          <Text as="span" variant="bodySm" tone="subdued">
                            ({col.totalItems}{" "}
                            {col.totalItems === 1 ? "item" : "items"})
                          </Text>
                        </InlineStack>
                      </button>
                      <Button
                        variant="plain"
                        icon={XIcon}
                        accessibilityLabel={`Remove all items in ${col.colLabel}`}
                        onClick={() =>
                          removeItemsByVariantIds(
                            col.productsList.flatMap((p) =>
                              p.variants.map((v) => v.variantId),
                            ),
                          )
                        }
                      />
                    </div>

                    {!colCollapsed && (
                      <div className="wss-group-children">
                        {col.productsList.map((prod) => {
                          if (prod.variants.length <= 1) {
                            return renderVariantRow(prod.variants[0], false);
                          }
                          const prodCollapsed = Boolean(
                            collapsedKeys[`prod:${prod.prodKey}`],
                          );
                          return (
                            <div key={prod.prodKey} className="wss-var-group">
                              <div className="wss-var-group-header">
                                <button
                                  type="button"
                                  className="wss-group-toggle"
                                  onClick={() =>
                                    toggleCollapse(`prod:${prod.prodKey}`)
                                  }
                                >
                                  <InlineStack gap="200" blockAlign="center">
                                    <span style={{ fontSize: 11, color: "#6b7280" }}>
                                      {prodCollapsed ? "▶" : "▼"}
                                    </span>
                                    <Thumbnail
                                      source={
                                        prod.imageUrl ||
                                        "https://cdn.shopify.com/s/files/1/0533/2089/files/placeholder-images-image_small.png"
                                      }
                                      alt={prod.productTitle}
                                      size="extraSmall"
                                    />
                                    <Text
                                      as="span"
                                      variant="bodyMd"
                                      fontWeight="semibold"
                                    >
                                      {prod.productTitle}
                                    </Text>
                                    <Text as="span" variant="bodySm" tone="subdued">
                                      ({prod.variants.length} variations)
                                    </Text>
                                  </InlineStack>
                                </button>
                                <Button
                                  variant="plain"
                                  icon={XIcon}
                                  accessibilityLabel={`Remove all variations of ${prod.productTitle}`}
                                  onClick={() =>
                                    removeItemsByVariantIds(
                                      prod.variants.map((v) => v.variantId),
                                    )
                                  }
                                />
                              </div>
                              {!prodCollapsed && (
                                <div className="wss-group-children">
                                  {prod.variants.map((v) =>
                                    renderVariantRow(v, true),
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </BlockStack>
          )}
        </div>
      )}
    </BlockStack>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={
        editingCampaign
          ? `Edit Amount Off Products: ${editingCampaign.name}`
          : "Schedule Amount Off Products"
      }
      primaryAction={{
        content: editingCampaign ? "Update Sale" : "Save Sale",
        loading: saving,
        onAction: handleSave,
      }}
      secondaryActions={[
        {
          content: expandedLayout ? "Compact View" : "Expand View",
          onAction: () => setExpandedLayout((prev) => !prev),
        },
        ...(editingCampaign && onDelete
          ? [
              {
                content: "Delete Sale",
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
                  ? "Sidekick applied your requested changes below. Review the updated schedule and click Update Sale to sync with Shopify Discounts."
                  : "Sidekick filled in your sale details below. Pick your products (and apply bulk discount if needed), then click Save Sale."}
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

          {expandedLayout ? (
            <InlineGrid columns={{ xs: 1, md: 2 }} gap="400">
              {settingsColumn}
              {productsColumn}
            </InlineGrid>
          ) : (
            <BlockStack gap="400">
              {settingsColumn}
              <Divider />
              {productsColumn}
            </BlockStack>
          )}
        </BlockStack>
      </Modal.Section>
    </Modal>
  );
}
