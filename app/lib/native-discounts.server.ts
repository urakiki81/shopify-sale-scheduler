import prisma from "../db.server";
import type { AdminGraphQLClient } from "./metafield-sync.server";
import { extractCollectionIdsFromConfig } from "./metafield-sync.server";

// --- AUTOMATIC DISCOUNT MUTATIONS ---
const DISCOUNT_AUTO_BASIC_CREATE = `#graphql
  mutation DiscountAutomaticBasicCreate($automaticBasicDiscount: DiscountAutomaticBasicInput!) {
    discountAutomaticBasicCreate(automaticBasicDiscount: $automaticBasicDiscount) {
      automaticDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_AUTO_BXGY_CREATE = `#graphql
  mutation DiscountAutomaticBxgyCreate($automaticBxgyDiscount: DiscountAutomaticBxgyInput!) {
    discountAutomaticBxgyCreate(automaticBxgyDiscount: $automaticBxgyDiscount) {
      automaticDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_AUTO_FREE_SHIPPING_CREATE = `#graphql
  mutation DiscountAutomaticFreeShippingCreate($freeShippingAutomaticDiscount: DiscountAutomaticFreeShippingInput!) {
    discountAutomaticFreeShippingCreate(freeShippingAutomaticDiscount: $freeShippingAutomaticDiscount) {
      automaticDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_AUTO_APP_CREATE = `#graphql
  mutation DiscountAutomaticAppCreate($automaticAppDiscount: DiscountAutomaticAppInput!) {
    discountAutomaticAppCreate(automaticAppDiscount: $automaticAppDiscount) {
      automaticAppDiscount { discountId }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_AUTO_DELETE = `#graphql
  mutation DiscountAutomaticDelete($id: ID!) {
    discountAutomaticDelete(id: $id) {
      deletedAutomaticDiscountId
      userErrors { field message }
    }
  }
`;

const DISCOUNT_AUTO_DEACTIVATE = `#graphql
  mutation DiscountAutomaticDeactivate($id: ID!) {
    discountAutomaticDeactivate(id: $id) {
      automaticDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_AUTO_ACTIVATE = `#graphql
  mutation DiscountAutomaticActivate($id: ID!) {
    discountAutomaticActivate(id: $id) {
      automaticDiscountNode { id }
      userErrors { field message }
    }
  }
`;

// --- CODE DISCOUNT MUTATIONS ---
const DISCOUNT_CODE_BASIC_CREATE = `#graphql
  mutation DiscountCodeBasicCreate($basicCodeDiscount: DiscountCodeBasicInput!) {
    discountCodeBasicCreate(basicCodeDiscount: $basicCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_CODE_BXGY_CREATE = `#graphql
  mutation DiscountCodeBxgyCreate($bxgyCodeDiscount: DiscountCodeBxgyInput!) {
    discountCodeBxgyCreate(bxgyCodeDiscount: $bxgyCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_CODE_FREE_SHIPPING_CREATE = `#graphql
  mutation DiscountCodeFreeShippingCreate($freeShippingCodeDiscount: DiscountCodeFreeShippingInput!) {
    discountCodeFreeShippingCreate(freeShippingCodeDiscount: $freeShippingCodeDiscount) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_CODE_APP_CREATE = `#graphql
  mutation DiscountCodeAppCreate($codeAppDiscount: DiscountCodeAppInput!) {
    discountCodeAppCreate(codeAppDiscount: $codeAppDiscount) {
      codeAppDiscount { discountId }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_CODE_DELETE = `#graphql
  mutation DiscountCodeDelete($id: ID!) {
    discountCodeDelete(id: $id) {
      deletedCodeDiscountId
      userErrors { field message }
    }
  }
`;

const DISCOUNT_CODE_DEACTIVATE = `#graphql
  mutation DiscountCodeDeactivate($id: ID!) {
    discountCodeDeactivate(id: $id) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const DISCOUNT_CODE_ACTIVATE = `#graphql
  mutation DiscountCodeActivate($id: ID!) {
    discountCodeActivate(id: $id) {
      codeDiscountNode { id }
      userErrors { field message }
    }
  }
`;

const FIND_DISCOUNT_FUNCTION_QUERY = `#graphql
  query FindDiscountFunction {
    shopifyFunctions(first: 25) {
      nodes {
        id
        title
        apiType
      }
    }
  }
`;

const COLLECTION_PRODUCTS_QUERY = `#graphql
  query ResolveCollectionProducts($id: ID!) {
    collection(id: $id) {
      products(first: 250) {
        nodes { id }
      }
    }
  }
`;

export interface CampaignWithItems {
  id: string;
  shop: string;
  saleCode: string;
  name: string;
  discountType: string;
  status: string;
  startsAt: Date;
  endsAt: Date;
  configJson: string;
  shopifyDiscountId: string | null;
  shopifyDiscountKind: string | null;
  items: Array<{
    productId: string;
    variantId: string;
    productTitle: string;
    regularPrice: number;
    salePrice: number;
    collectionId: string | null;
  }>;
}

function isCodeDiscountGid(gid: string | null | undefined): boolean {
  return Boolean(gid && gid.includes("DiscountCodeNode"));
}

/**
 * Inspects a Simple / Auto Sale's items to determine whether all items share
 * a uniform percentage discount or uniform fixed amount off.
 */
export function detectUniformSimpleDiscount(
  items: Array<{ regularPrice: number; salePrice: number }>,
  config: Record<string, unknown>,
):
  | { kind: "percentage"; value: number }
  | { kind: "fixed_off"; value: number }
  | { kind: "custom_per_variant" } {
  const mode = config.discountMode as string | undefined;
  const val = Number(config.discountValue ?? 0);

  if (mode === "percentage" && val > 0 && val <= 100) {
    const allMatch =
      items.length === 0 ||
      items.every((i) => {
        const expected =
          Math.round(i.regularPrice * (1 - val / 100) * 100) / 100;
        return Math.abs(expected - i.salePrice) <= 0.02;
      });
    if (allMatch) return { kind: "percentage", value: val };
  }

  if (mode === "fixed_off" && val > 0) {
    const allMatch =
      items.length === 0 ||
      items.every((i) => {
        const expected = Math.max(
          0,
          Math.round((i.regularPrice - val) * 100) / 100,
        );
        return Math.abs(expected - i.salePrice) <= 0.02;
      });
    if (allMatch) return { kind: "fixed_off", value: val };
  }

  if (items.length === 0) return { kind: "custom_per_variant" };

  const pcts = items
    .filter((i) => i.regularPrice > 0)
    .map(
      (i) =>
        Math.round(((i.regularPrice - i.salePrice) / i.regularPrice) * 1000) /
        10,
    );
  if (
    pcts.length > 0 &&
    pcts[0] > 0 &&
    pcts.every((p) => Math.abs(p - pcts[0]) <= 0.5)
  ) {
    return { kind: "percentage", value: Math.min(100, pcts[0]) };
  }

  const diffs = items.map(
    (i) => Math.round((i.regularPrice - i.salePrice) * 100) / 100,
  );
  if (
    diffs.length > 0 &&
    diffs[0] > 0 &&
    diffs.every((d) => Math.abs(d - diffs[0]) <= 0.02)
  ) {
    return { kind: "fixed_off", value: diffs[0] };
  }

  return { kind: "custom_per_variant" };
}

/**
 * Deletes an existing Shopify Automatic OR Code Discount node by GID.
 */
export async function deleteShopifyDiscount(
  admin: AdminGraphQLClient,
  shopifyDiscountId: string | null | undefined,
): Promise<string[]> {
  if (!shopifyDiscountId) return [];
  const isCode = isCodeDiscountGid(shopifyDiscountId);
  try {
    const res = await admin.graphql(
      isCode ? DISCOUNT_CODE_DELETE : DISCOUNT_AUTO_DELETE,
      { variables: { id: shopifyDiscountId } },
    );
    const json = (await res.json()) as {
      data?: Record<string, { userErrors?: Array<{ message: string }> }>;
    };
    const key = isCode ? "discountCodeDelete" : "discountAutomaticDelete";
    return json.data?.[key]?.userErrors?.map((e) => e.message) ?? [];
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
}

/**
 * Activates or deactivates a campaign's native Shopify Automatic OR Code discount node.
 */
export async function setShopifyDiscountPaused(
  admin: AdminGraphQLClient,
  shopifyDiscountId: string | null | undefined,
  paused: boolean,
): Promise<string[]> {
  if (!shopifyDiscountId) return [];
  const isCode = isCodeDiscountGid(shopifyDiscountId);
  const query = isCode
    ? paused
      ? DISCOUNT_CODE_DEACTIVATE
      : DISCOUNT_CODE_ACTIVATE
    : paused
      ? DISCOUNT_AUTO_DEACTIVATE
      : DISCOUNT_AUTO_ACTIVATE;
  const key = isCode
    ? paused
      ? "discountCodeDeactivate"
      : "discountCodeActivate"
    : paused
      ? "discountAutomaticDeactivate"
      : "discountAutomaticActivate";

  try {
    const res = await admin.graphql(query, {
      variables: { id: shopifyDiscountId },
    });
    const json = (await res.json()) as {
      data?: Record<string, { userErrors?: Array<{ message: string }> }>;
    };
    return json.data?.[key]?.userErrors?.map((e) => e.message) ?? [];
  } catch (err) {
    return [err instanceof Error ? err.message : String(err)];
  }
}

function buildDiscountItemsInput(
  targets: Array<{
    type: string;
    id: string;
    variantIds?: string[];
    totalVariantsCount?: number;
  }>,
): Record<string, unknown> {
  const productIds: string[] = [];
  const variantIds: string[] = [];
  const collectionIds: string[] = [];

  for (const t of targets) {
    if (t.type === "collection") {
      collectionIds.push(t.id);
    } else if (t.type === "variant") {
      variantIds.push(t.id);
    } else if (
      Array.isArray(t.variantIds) &&
      t.variantIds.length > 0 &&
      t.totalVariantsCount &&
      t.variantIds.length < t.totalVariantsCount
    ) {
      for (const vid of t.variantIds) variantIds.push(vid);
    } else {
      productIds.push(t.id);
    }
  }

  if (
    collectionIds.length > 0 &&
    productIds.length === 0 &&
    variantIds.length === 0
  ) {
    return { collections: { add: collectionIds } };
  }

  const products: Record<string, string[]> = {};
  if (productIds.length > 0) products.productsToAdd = productIds;
  if (variantIds.length > 0) products.productVariantsToAdd = variantIds;
  return { products };
}

async function resolveCollectionProducts(
  admin: AdminGraphQLClient,
  config: Record<string, unknown>,
): Promise<Record<string, string[]>> {
  const colIds = extractCollectionIdsFromConfig(config);
  const map: Record<string, string[]> = {};
  for (const cid of colIds) {
    try {
      const res = await admin.graphql(COLLECTION_PRODUCTS_QUERY, {
        variables: { id: cid },
      });
      const json = (await res.json()) as {
        data?: { collection?: { products?: { nodes: Array<{ id: string }> } } };
      };
      map[cid] = json.data?.collection?.products?.nodes.map((n) => n.id) ?? [];
    } catch {
      map[cid] = [];
    }
  }
  return map;
}

function formatUserErrors(
  label: string,
  userErrors?: Array<{ field?: string[]; message: string }>,
  graphqlErrors?: Array<{ message: string }>,
): string[] {
  const out: string[] = [];
  if (userErrors?.length) {
    console.error(`[native-discounts] ${label} userErrors:`, JSON.stringify(userErrors));
    out.push(
      ...userErrors.map(
        (e) =>
          `${label}${e.field?.length ? ` (${e.field.join(".")})` : ""}: ${e.message}`,
      ),
    );
  }
  if (graphqlErrors?.length) {
    console.error(`[native-discounts] ${label} GraphQL errors:`, JSON.stringify(graphqlErrors));
    out.push(...graphqlErrors.map((e) => `GraphQL: ${e.message}`));
  }
  return out;
}

/**
 * Syncs a campaign to Shopify's native Discounts section using either Automatic
 * or Discount Code mutations based on `config.discountMethod` ("automatic" | "code").
 */
export async function syncCampaignToShopifyDiscount(
  campaign: CampaignWithItems,
  admin: AdminGraphQLClient,
): Promise<{
  shopifyDiscountId: string | null;
  shopifyDiscountKind: string | null;
  warnings: string[];
}> {
  const warnings: string[] = [];
  let config: Record<string, unknown> = {};
  try {
    config = JSON.parse(campaign.configJson || "{}");
  } catch {
    config = {};
  }

  // Unlink previous Shopify Discount GID before deleting it so a fast
  // discounts/delete webhook for the old node never deletes this campaign.
  if (campaign.shopifyDiscountId) {
    const oldDiscountId = campaign.shopifyDiscountId;
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: { shopifyDiscountId: null },
    });
    await deleteShopifyDiscount(admin, oldDiscountId);
  }

  const isSimple =
    campaign.discountType === "simple" ||
    campaign.discountType === "ai_create_sale";
  const deliveryMode = String(config.deliveryMode || "native_discount");
  if (isSimple && deliveryMode === "catalog_price") {
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        shopifyDiscountId: null,
        shopifyDiscountKind: "catalog_price",
      },
    });
    return {
      shopifyDiscountId: null,
      shopifyDiscountKind: "catalog_price",
      warnings,
    };
  }

  const isCodeMethod = String(config.discountMethod || "automatic") === "code";
  const discountCode = String(config.discountCode || "").trim();
  const usageLimit =
    config.usageLimit !== null &&
    config.usageLimit !== undefined &&
    Number(config.usageLimit) > 0
      ? Math.floor(Number(config.usageLimit))
      : undefined;
  const appliesOncePerCustomer = Boolean(config.appliesOncePerCustomer);

  // Common extra fields only included for Discount Code mutations
  const codeFields = isCodeMethod
    ? {
        code: discountCode,
        context: { all: "ALL" },
        appliesOncePerCustomer,
        ...(usageLimit ? { usageLimit } : {}),
      }
    : {};

  const combinesWith = {
    productDiscounts: config.combinesWithProductDiscounts !== false,
    orderDiscounts: config.combinesWithOrderDiscounts !== false,
    shippingDiscounts: config.combinesWithShippingDiscounts !== false,
  };

  const startsAt = campaign.startsAt.toISOString();
  const endsAt = campaign.endsAt.toISOString();
  const title = campaign.name;

  const isUniqueTitleError = (
    errs?: Array<{ field?: string[]; message: string }>,
  ) =>
    Boolean(
      errs?.some((e) => e.message.toLowerCase().includes("must be unique")),
    );

  let appliedTitle = title;

  async function submitWithUniqueTitle<
    TJson,
    TNode extends { userErrors?: Array<{ field?: string[]; message: string }> },
  >(
    submitFn: (discountTitle: string) => Promise<TJson>,
    getNode: (json: TJson) => TNode | undefined,
  ): Promise<{ json: TJson; node: TNode | undefined }> {
    let json = await submitFn(title);
    let node = getNode(json);

    if (isCodeMethod || !isUniqueTitleError(node?.userErrors)) {
      return { json, node };
    }

    // Wait briefly and retry the exact title once in case Shopify was still
    // releasing the title from the just-deleted previous node of this campaign.
    await new Promise((r) => setTimeout(r, 250));
    json = await submitFn(title);
    node = getNode(json);
    if (!isUniqueTitleError(node?.userErrors)) {
      return { json, node };
    }

    // Another automatic discount in Shopify already owns this exact title.
    // Use a clean human-readable number instead of a random hash/date suffix.
    for (let suffix = 2; suffix <= 10; suffix++) {
      const candidate = `${title} (${suffix})`;
      json = await submitFn(candidate);
      node = getNode(json);
      if (!isUniqueTitleError(node?.userErrors)) {
        appliedTitle = candidate;
        warnings.push(
          `Shopify requires automatic discounts to have unique titles. Because another discount is already named "${title}", this one was saved as "${candidate}".`,
        );
        return { json, node };
      }
    }

    return { json, node };
  }

  let createdId: string | null = null;
  let createdKind: string | null = null;

  const finalize = async () => {
    if (createdId && campaign.status === "paused") {
      await setShopifyDiscountPaused(admin, createdId, true);
    }
    await prisma.campaign.update({
      where: { id: campaign.id },
      data: {
        ...(appliedTitle !== campaign.name ? { name: appliedTitle } : {}),
        shopifyDiscountId: createdId,
        shopifyDiscountKind: createdKind,
      },
    });
    return {
      shopifyDiscountId: createdId,
      shopifyDiscountKind: createdKind,
      warnings,
    };
  };

  // 1. AMOUNT OFF PRODUCTS (SIMPLE SALE)
  if (isSimple && campaign.items.length > 0) {
    const uniform = detectUniformSimpleDiscount(campaign.items, config);
    if (uniform.kind === "percentage" || uniform.kind === "fixed_off") {
      const variantIds = Array.from(
        new Set(campaign.items.map((i) => i.variantId)),
      );
      const value =
        uniform.kind === "percentage"
          ? { percentage: Math.round((uniform.value / 100) * 10000) / 10000 }
          : {
              discountAmount: {
                amount: uniform.value.toFixed(2),
                appliesOnEachItem: true,
              },
            };

      const basePayload = {
        title,
        startsAt,
        endsAt,
        combinesWith,
        ...codeFields,
        customerGets: {
          value,
          items: {
            products: {
              productVariantsToAdd: variantIds,
            },
          },
        },
      };

      try {
        const submitBasic = async (discountTitle: string) => {
          const payload = { ...basePayload, title: discountTitle };
          const res = await admin.graphql(
            isCodeMethod ? DISCOUNT_CODE_BASIC_CREATE : DISCOUNT_AUTO_BASIC_CREATE,
            {
              variables: isCodeMethod
                ? { basicCodeDiscount: payload }
                : { automaticBasicDiscount: payload },
            },
          );
          return (await res.json()) as {
            data?: {
              discountAutomaticBasicCreate?: {
                automaticDiscountNode?: { id: string };
                userErrors?: Array<{ field?: string[]; message: string }>;
              };
              discountCodeBasicCreate?: {
                codeDiscountNode?: { id: string };
                userErrors?: Array<{ field?: string[]; message: string }>;
              };
            };
            errors?: Array<{ message: string }>;
          };
        };

        const { json, node } = await submitWithUniqueTitle(submitBasic, (j) =>
          isCodeMethod
            ? j.data?.discountCodeBasicCreate
            : j.data?.discountAutomaticBasicCreate,
        );

        createdId = isCodeMethod
          ? (json.data?.discountCodeBasicCreate?.codeDiscountNode?.id ?? null)
          : (json.data?.discountAutomaticBasicCreate?.automaticDiscountNode?.id ??
              null);
        warnings.push(
          ...formatUserErrors(
            "Shopify Amount Off Products",
            node?.userErrors,
            json.errors,
          ),
        );
        if (createdId) {
          createdKind = isCodeMethod ? "native_code_basic" : "native_basic";
        }
      } catch (err) {
        console.error("[native-discounts] Basic exception:", err);
        warnings.push(
          `Shopify Amount Off Products error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      return finalize();
    }
  }

  // 2. AMOUNT OFF ORDER (TOTAL SPEND)
  if (campaign.discountType === "total_spend") {
    const minRequirementType = String(
      config.minRequirementType ||
        (Number(config.threshold || 0) > 0 ? "subtotal" : "none"),
    );
    const threshold = Number(config.threshold || 0);
    const minQuantity = Math.max(1, Math.floor(Number(config.minQuantity || 1)));
    const amount = Number(config.discountAmount || 0);
    const amountType = String(config.amountType || "percentage");
    const appliesOnOneTimePurchase = config.appliesOnOneTimePurchase !== false;
    const appliesOnSubscription = config.appliesOnSubscription === true;

    if (amount > 0) {
      const value =
        amountType === "percentage"
          ? {
              percentage:
                Math.round((Math.min(100, amount) / 100) * 10000) / 10000,
            }
          : {
              discountAmount: {
                amount: amount.toFixed(2),
                appliesOnEachItem: false,
              },
            };

      const minimumRequirement =
        minRequirementType === "subtotal" && threshold > 0
          ? { subtotal: { greaterThanOrEqualToSubtotal: threshold.toFixed(2) } }
          : minRequirementType === "quantity" && minQuantity > 0
            ? { quantity: { greaterThanOrEqualToQuantity: String(minQuantity) } }
            : undefined;

      const customerGetsInput: Record<string, unknown> = {
        value,
        items: { all: true },
      };
      if (appliesOnSubscription || !appliesOnOneTimePurchase) {
        customerGetsInput.appliesOnOneTimePurchase = appliesOnOneTimePurchase;
        customerGetsInput.appliesOnSubscription = appliesOnSubscription;
      }

      const basePayload = {
        title,
        startsAt,
        endsAt,
        combinesWith,
        ...codeFields,
        ...(minimumRequirement ? { minimumRequirement } : {}),
        customerGets: customerGetsInput,
      };

      try {
        const submitOrder = async (discountTitle: string) => {
          const payload = { ...basePayload, title: discountTitle };
          const res = await admin.graphql(
            isCodeMethod ? DISCOUNT_CODE_BASIC_CREATE : DISCOUNT_AUTO_BASIC_CREATE,
            {
              variables: isCodeMethod
                ? { basicCodeDiscount: payload }
                : { automaticBasicDiscount: payload },
            },
          );
          return (await res.json()) as {
            data?: {
              discountAutomaticBasicCreate?: {
                automaticDiscountNode?: { id: string };
                userErrors?: Array<{ field?: string[]; message: string }>;
              };
              discountCodeBasicCreate?: {
                codeDiscountNode?: { id: string };
                userErrors?: Array<{ field?: string[]; message: string }>;
              };
            };
            errors?: Array<{ message: string }>;
          };
        };

        const { json, node } = await submitWithUniqueTitle(submitOrder, (j) =>
          isCodeMethod
            ? j.data?.discountCodeBasicCreate
            : j.data?.discountAutomaticBasicCreate,
        );

        createdId = isCodeMethod
          ? (json.data?.discountCodeBasicCreate?.codeDiscountNode?.id ?? null)
          : (json.data?.discountAutomaticBasicCreate?.automaticDiscountNode?.id ??
              null);
        warnings.push(
          ...formatUserErrors(
            "Shopify Amount Off Order",
            node?.userErrors,
            json.errors,
          ),
        );
        if (createdId) {
          createdKind = isCodeMethod ? "native_code_basic" : "native_basic";
        }
      } catch (err) {
        console.error("[native-discounts] Amount Off Order exception:", err);
        warnings.push(
          `Shopify Amount Off Order error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return finalize();
  }

  // 3. BUY X GET Y (BOGO)
  if (campaign.discountType === "buy_x_for_y_discount") {
    const buyItems = Array.isArray(config.buyItems)
      ? (config.buyItems as Array<{
          type: string;
          id: string;
          qty?: number;
          variantIds?: string[];
          totalVariantsCount?: number;
        }>)
      : [];
    const getItems = Array.isArray(config.getItems)
      ? (config.getItems as Array<{
          type: string;
          id: string;
          qty?: number;
          variantIds?: string[];
          totalVariantsCount?: number;
        }>)
      : [];

    const buyConditionType = String(config.buyConditionType || "quantity");
    const buyQty = Math.max(
      1,
      Number(config.buyQuantity ?? buyItems[0]?.qty ?? 1),
    );
    const buyAmount = Math.max(0.01, Number(config.buyAmount ?? 0));
    const getQty = Math.max(
      1,
      Number(config.getQuantity ?? getItems[0]?.qty ?? 1),
    );

    const effectType = String(
      config.discountEffectType ||
        (Number(config.discountPercentage ?? 100) >= 100 ? "free" : "percentage"),
    );
    const pct = Math.min(
      100,
      Math.max(1, Number(config.discountPercentage ?? 100)),
    );
    const amountOff = Math.max(0.01, Number(config.discountAmountOff ?? 0));

    const usesPerOrderLimit =
      config.usesPerOrderLimit !== null &&
      config.usesPerOrderLimit !== undefined &&
      Number(config.usesPerOrderLimit) > 0
        ? String(Math.floor(Number(config.usesPerOrderLimit)))
        : undefined;

    const appliesOnOneTimePurchase = config.appliesOnOneTimePurchase !== false;
    const appliesOnSubscription = config.appliesOnSubscription === true;

    const buyMixed =
      buyItems.some((b) => b.type === "collection") &&
      buyItems.some((b) => b.type !== "collection");
    const getMixed =
      getItems.some((g) => g.type === "collection") &&
      getItems.some((g) => g.type !== "collection");

    if (buyItems.length > 0 && getItems.length > 0 && !buyMixed && !getMixed) {
      const customerBuysValue =
        buyConditionType === "amount"
          ? { amount: buyAmount.toFixed(2) }
          : { quantity: String(buyQty) };

      const effect =
        effectType === "free"
          ? { percentage: 1.0 }
          : effectType === "amount"
            ? { amount: amountOff.toFixed(2) }
            : { percentage: Math.round((pct / 100) * 10000) / 10000 };

      const customerGetsInput: Record<string, unknown> = {
        items: buildDiscountItemsInput(getItems),
        value: {
          discountOnQuantity: {
            quantity: String(getQty),
            effect,
          },
        },
      };

      if (appliesOnSubscription || !appliesOnOneTimePurchase) {
        customerGetsInput.appliesOnOneTimePurchase = appliesOnOneTimePurchase;
        customerGetsInput.appliesOnSubscription = appliesOnSubscription;
      }

      const basePayload = {
        title,
        startsAt,
        endsAt,
        combinesWith,
        ...codeFields,
        ...(usesPerOrderLimit ? { usesPerOrderLimit } : {}),
        customerBuys: {
          items: buildDiscountItemsInput(buyItems),
          value: customerBuysValue,
        },
        customerGets: customerGetsInput,
      };

      try {
        const submitBxgy = async (discountTitle: string) => {
          const payload = { ...basePayload, title: discountTitle };
          const res = await admin.graphql(
            isCodeMethod ? DISCOUNT_CODE_BXGY_CREATE : DISCOUNT_AUTO_BXGY_CREATE,
            {
              variables: isCodeMethod
                ? { bxgyCodeDiscount: payload }
                : { automaticBxgyDiscount: payload },
            },
          );
          return (await res.json()) as {
            data?: {
              discountAutomaticBxgyCreate?: {
                automaticDiscountNode?: { id: string };
                userErrors?: Array<{ field?: string[]; message: string }>;
              };
              discountCodeBxgyCreate?: {
                codeDiscountNode?: { id: string };
                userErrors?: Array<{ field?: string[]; message: string }>;
              };
            };
            errors?: Array<{ message: string }>;
          };
        };

        const { json, node } = await submitWithUniqueTitle(submitBxgy, (j) =>
          isCodeMethod
            ? j.data?.discountCodeBxgyCreate
            : j.data?.discountAutomaticBxgyCreate,
        );

        createdId = isCodeMethod
          ? (json.data?.discountCodeBxgyCreate?.codeDiscountNode?.id ?? null)
          : (json.data?.discountAutomaticBxgyCreate?.automaticDiscountNode?.id ??
              null);
        warnings.push(
          ...formatUserErrors(
            "Shopify Buy X Get Y",
            node?.userErrors,
            json.errors,
          ),
        );
        if (createdId) {
          createdKind = isCodeMethod ? "native_code_bxgy" : "native_bxgy";
        }
      } catch (err) {
        console.error("[native-discounts] BXGY exception:", err);
        warnings.push(
          `Shopify Buy X Get Y error: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    return finalize();
  }

  // 4. FREE SHIPPING
  if (campaign.discountType === "free_shipping") {
    const destinationType = String(config.destinationType || "all");
    const countryCodes = Array.isArray(config.countryCodes)
      ? (config.countryCodes as string[])
          .map((c) => String(c).trim().toUpperCase())
          .filter((c) => /^[A-Z]{2}$/.test(c))
      : [];

    const hasMaxShippingPrice = Boolean(config.hasMaxShippingPrice);
    const maximumShippingPrice = Number(config.maximumShippingPrice || 0);
    const minRequirementType = String(
      config.minRequirementType ||
        (Number(config.threshold || 0) > 0 ? "subtotal" : "none"),
    );
    const threshold = Number(config.threshold || 0);
    const minQuantity = Math.max(1, Math.floor(Number(config.minQuantity || 1)));
    const appliesOnOneTimePurchase = config.appliesOnOneTimePurchase !== false;
    const appliesOnSubscription = config.appliesOnSubscription === true;

    const destination =
      destinationType === "countries" && countryCodes.length > 0
        ? { countries: { add: countryCodes, includeRestOfWorld: false } }
        : { all: true };

    const minimumRequirement =
      minRequirementType === "subtotal" && threshold > 0
        ? { subtotal: { greaterThanOrEqualToSubtotal: threshold.toFixed(2) } }
        : minRequirementType === "quantity" && minQuantity > 0
          ? { quantity: { greaterThanOrEqualToQuantity: String(minQuantity) } }
          : undefined;

    const basePayload: Record<string, unknown> = {
      title,
      startsAt,
      endsAt,
      combinesWith: {
        productDiscounts: combinesWith.productDiscounts,
        orderDiscounts: combinesWith.orderDiscounts,
      },
      ...codeFields,
      destination,
      ...(hasMaxShippingPrice && maximumShippingPrice > 0
        ? { maximumShippingPrice: maximumShippingPrice.toFixed(2) }
        : {}),
      ...(minimumRequirement ? { minimumRequirement } : {}),
    };

    if (appliesOnSubscription || !appliesOnOneTimePurchase) {
      basePayload.appliesOnOneTimePurchase = appliesOnOneTimePurchase;
      basePayload.appliesOnSubscription = appliesOnSubscription;
    }

    try {
      const submitShip = async (discountTitle: string) => {
        const payload = { ...basePayload, title: discountTitle };
        const res = await admin.graphql(
          isCodeMethod
            ? DISCOUNT_CODE_FREE_SHIPPING_CREATE
            : DISCOUNT_AUTO_FREE_SHIPPING_CREATE,
          {
            variables: isCodeMethod
              ? { freeShippingCodeDiscount: payload }
              : { freeShippingAutomaticDiscount: payload },
          },
        );
        return (await res.json()) as {
          data?: {
            discountAutomaticFreeShippingCreate?: {
              automaticDiscountNode?: { id: string };
              userErrors?: Array<{ field?: string[]; message: string }>;
            };
            discountCodeFreeShippingCreate?: {
              codeDiscountNode?: { id: string };
              userErrors?: Array<{ field?: string[]; message: string }>;
            };
          };
          errors?: Array<{ message: string }>;
        };
      };

      const { json, node } = await submitWithUniqueTitle(submitShip, (j) =>
        isCodeMethod
          ? j.data?.discountCodeFreeShippingCreate
          : j.data?.discountAutomaticFreeShippingCreate,
      );

      createdId = isCodeMethod
        ? (json.data?.discountCodeFreeShippingCreate?.codeDiscountNode?.id ??
            null)
        : (json.data?.discountAutomaticFreeShippingCreate?.automaticDiscountNode
            ?.id ?? null);
      warnings.push(
        ...formatUserErrors(
          "Shopify Free Shipping",
          node?.userErrors,
          json.errors,
        ),
      );
      if (createdId) {
        createdKind = isCodeMethod
          ? "native_code_free_shipping"
          : "native_free_shipping";
      }
    } catch (err) {
      console.error("[native-discounts] Free Shipping exception:", err);
      warnings.push(
        `Shopify Free Shipping error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }

    return finalize();
  }

  // 5. ADVANCED TYPES (Bulk Tiers, Free Gift, Bundle, Custom Per-Variant Simple)
  //    -> Per-campaign Shopify Function Automatic OR Code Discount!
  const fnRes = await admin.graphql(FIND_DISCOUNT_FUNCTION_QUERY);
  const fnJson = (await fnRes.json()) as {
    data?: {
      shopifyFunctions?: {
        nodes: Array<{ id: string; title: string; apiType: string }>;
      };
    };
  };
  const discountFn = fnJson.data?.shopifyFunctions?.nodes.find(
    (f) =>
      f.apiType === "discounts" ||
      f.title.toLowerCase().includes("sale scheduler"),
  );

  if (discountFn) {
    const resolvedCollectionProductIds = await resolveCollectionProducts(
      admin,
      config,
    );

    const rulePayload = {
      version: 1,
      syncedAt: new Date().toISOString(),
      rules: [
        {
          id: campaign.id,
          saleCode: campaign.saleCode,
          name: campaign.name,
          discountType: campaign.discountType,
          startsAt,
          endsAt,
          config: isSimple
            ? {
                ...config,
                variantPrices: Object.fromEntries(
                  campaign.items.map((i) => [
                    i.variantId,
                    {
                      regularPrice: i.regularPrice,
                      salePrice: i.salePrice,
                    },
                  ]),
                ),
              }
            : config,
          ...(Object.keys(resolvedCollectionProductIds).length > 0
            ? { resolvedCollectionProductIds }
            : {}),
        },
      ],
    };

    const appPayload = {
      title,
      functionId: discountFn.id,
      startsAt,
      endsAt,
      discountClasses: ["PRODUCT"],
      combinesWith,
      ...codeFields,
      metafields: [
        {
          namespace: "$app:sale_scheduler",
          key: "function_config",
          type: "json",
          value: JSON.stringify(rulePayload),
        },
      ],
    };

    try {
      const submitApp = async (discountTitle: string) => {
        const payload = { ...appPayload, title: discountTitle };
        const appRes = await admin.graphql(
          isCodeMethod ? DISCOUNT_CODE_APP_CREATE : DISCOUNT_AUTO_APP_CREATE,
          {
            variables: isCodeMethod
              ? { codeAppDiscount: payload }
              : { automaticAppDiscount: payload },
          },
        );
        return (await appRes.json()) as {
          data?: {
            discountAutomaticAppCreate?: {
              automaticAppDiscount?: { discountId: string };
              userErrors?: Array<{ field?: string[]; message: string }>;
            };
            discountCodeAppCreate?: {
              codeAppDiscount?: { discountId: string };
              userErrors?: Array<{ field?: string[]; message: string }>;
            };
          };
          errors?: Array<{ message: string }>;
        };
      };

      const { json: appJson, node } = await submitWithUniqueTitle(
        submitApp,
        (j) =>
          isCodeMethod
            ? j.data?.discountCodeAppCreate
            : j.data?.discountAutomaticAppCreate,
      );

      createdId = isCodeMethod
        ? (appJson.data?.discountCodeAppCreate?.codeAppDiscount?.discountId ??
            null)
        : (appJson.data?.discountAutomaticAppCreate?.automaticAppDiscount
            ?.discountId ?? null);
      warnings.push(
        ...formatUserErrors(
          "Shopify App Discount",
          node?.userErrors,
          appJson.errors,
        ),
      );
      if (createdId) {
        createdKind = isCodeMethod ? "app_code_function" : "app_function";
      }
    } catch (err) {
      console.error("[native-discounts] App Discount exception:", err);
      warnings.push(
        `Shopify App Discount error: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    warnings.push(
      "Discount Function not found on store; restart `npm run dev` or run `shopify app deploy`.",
    );
  }

  return finalize();
}
