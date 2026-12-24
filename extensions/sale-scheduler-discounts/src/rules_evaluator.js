/**
 * Shared pure-JS evaluator for the OtterWP Sale Scheduler Shopify Discount Function.
 * Zero external dependencies so it compiles cleanly to Shopify Functions Wasm
 * and can also be exhaustively unit-tested with Vitest.
 */

/**
 * Checks whether a rule is active for the shop's current date (YYYY-MM-DD).
 * @param {{ startsAt?: string, endsAt?: string }} rule
 * @param {string | undefined} shopDateStr
 */
export function isRuleActiveForDate(rule, shopDateStr) {
  if (!rule.startsAt || !rule.endsAt) return false;
  if (!shopDateStr) return true;
  const startDay = String(rule.startsAt).slice(0, 10);
  const endDay = String(rule.endsAt).slice(0, 10);
  return shopDateStr >= startDay && shopDateStr <= endDay;
}

/**
 * Builds a Set of excluded Shopify Product GIDs for a rule.
 */
export function buildExcludedProductSet(rule) {
  const excluded = new Set();
  const cfg = rule.config || {};
  const colMap = rule.resolvedCollectionProductIds || {};

  if (Array.isArray(cfg.excludedProductIds)) {
    for (const id of cfg.excludedProductIds) excluded.add(id);
  }
  if (Array.isArray(cfg.excludedCollectionIds)) {
    for (const cid of cfg.excludedCollectionIds) {
      const prods = colMap[cid] || [];
      for (const pid of prods) excluded.add(pid);
    }
  }
  return excluded;
}

/**
 * Checks if a cart line matches a target { type: "product"|"variant"|"collection", id }.
 */
export function lineMatchesTarget(line, target, colMap) {
  const merch = line.merchandise;
  if (!merch || merch.__typename !== "ProductVariant") return false;
  const variantId = merch.id;
  const productId = merch.product?.id;

  if (target.type === "variant") return variantId === target.id;
  if (target.type === "product") {
    if (productId !== target.id) return false;
    if (Array.isArray(target.variantIds) && target.variantIds.length > 0) {
      return target.variantIds.includes(variantId);
    }
    return true;
  }
  if (target.type === "collection") {
    const prodIds = (colMap && colMap[target.id]) || [];
    return Boolean(productId && prodIds.includes(productId));
  }
  return false;
}

/**
 * Computes cart subtotal excluding excluded products and an optional excluded variant (e.g. free gift).
 */
export function computeAdjustedSubtotal(lines, excludedProductSet, skipVariantId) {
  let subtotal = 0;
  for (const line of lines) {
    const merch = line.merchandise;
    if (!merch || merch.__typename !== "ProductVariant") continue;
    if (skipVariantId && merch.id === skipVariantId) continue;
    if (merch.product?.id && excludedProductSet.has(merch.product.id)) continue;
    subtotal += parseFloat(line.cost?.subtotalAmount?.amount || "0");
  }
  return subtotal;
}

/**
 * Evaluates all active cart-line and order discount rules.
 */
export function evaluateCartLineAndOrderDiscounts(input) {
  const rawConfig = input?.discount?.metafield?.value;
  if (!rawConfig) return { operations: [] };

  let parsed;
  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    return { operations: [] };
  }

  const rules = Array.isArray(parsed.rules) ? parsed.rules : [];
  const lines = input?.cart?.lines || [];
  if (rules.length === 0 || lines.length === 0) return { operations: [] };

  const shopDate = input?.shop?.localTime?.date;
  const discountClasses = input?.discount?.discountClasses || [];
  const hasProductClass = discountClasses.includes("PRODUCT");
  const hasOrderClass = discountClasses.includes("ORDER");

  const productCandidates = [];
  const orderCandidates = [];

  for (const rule of rules) {
    if (!isRuleActiveForDate(rule, shopDate)) continue;
    const cfg = rule.config || {};
    const colMap = rule.resolvedCollectionProductIds || {};
    const excludedProducts = buildExcludedProductSet(rule);

    // 0. SIMPLE / AUTO SALE CUSTOM PER-VARIANT PRICES (fallback when variants have non-uniform sale prices)
    if (
      (rule.discountType === "simple" || rule.discountType === "ai_create_sale") &&
      hasProductClass &&
      cfg.variantPrices &&
      typeof cfg.variantPrices === "object"
    ) {
      for (const line of lines) {
        const merch = line.merchandise;
        if (!merch || merch.__typename !== "ProductVariant") continue;
        const spec = cfg.variantPrices[merch.id];
        if (!spec) continue;
        const unitPrice = parseFloat(
          line.cost?.amountPerQuantity?.amount || String(spec.regularPrice || 0),
        );
        const targetSale = Number(spec.salePrice ?? unitPrice);
        const perUnitDiff = Math.round((unitPrice - targetSale) * 100) / 100;
        if (perUnitDiff > 0) {
          productCandidates.push({
            message: cfg.notice || rule.name,
            targets: [{ cartLine: { id: line.id } }],
            value: {
              fixedAmount: {
                amount: perUnitDiff.toFixed(2),
                appliesToEachItem: true,
              },
            },
          });
        }
      }
    }

    // 1. TOTAL SPEND ORDER DISCOUNT
    if (rule.discountType === "total_spend" && hasOrderClass) {
      const threshold = Number(cfg.threshold || 0);
      const amount = Number(cfg.discountAmount || 0);
      if (threshold > 0 && amount > 0) {
        const eligibleSubtotal = computeAdjustedSubtotal(lines, excludedProducts);
        if (eligibleSubtotal >= threshold) {
          const message =
            cfg.notice ||
            `${rule.name} (${cfg.amountType === "percentage" ? `${amount}% off` : `$${amount} off`})`;
          orderCandidates.push({
            message,
            targets: [{ orderSubtotal: { excludedCartLineIds: [] } }],
            value:
              cfg.amountType === "percentage"
                ? { percentage: { value: Math.min(100, amount) } }
                : { fixedAmount: { amount: amount.toFixed(2) } },
          });
        }
      }
    }

    // 2. FREE GIFT WITH SPEND (100% off 1 unit of gift variant)
    if (rule.discountType === "free_products" && hasProductClass) {
      const threshold = Number(cfg.threshold || 0);
      const giftVariantId = cfg.giftVariantId;
      if (threshold > 0 && giftVariantId) {
        const eligibleSubtotal = computeAdjustedSubtotal(
          lines,
          excludedProducts,
          giftVariantId,
        );
        if (eligibleSubtotal >= threshold) {
          const giftLine = lines.find(
            (l) =>
              l.merchandise?.__typename === "ProductVariant" &&
              l.merchandise.id === giftVariantId,
          );
          if (giftLine) {
            productCandidates.push({
              message: cfg.notice || `${rule.name} (Free Gift)`,
              targets: [{ cartLine: { id: giftLine.id, quantity: 1 } }],
              value: { percentage: { value: 100 } },
            });
          }
        }
      }
    }

    // 3. BULK / TIERED VOLUME DISCOUNT
    if (rule.discountType === "bulk_discount" && hasProductClass) {
      const tiers = Array.isArray(cfg.tiers) ? cfg.tiers : [];
      const targets = Array.isArray(cfg.targets) ? cfg.targets : [];
      const appliesTo = cfg.appliesTo || "qualifying";

      const qualifyingLines = [];
      let totalQualifyingQty = 0;

      for (const line of lines) {
        const merch = line.merchandise;
        if (!merch || merch.__typename !== "ProductVariant") continue;
        if (merch.product?.id && excludedProducts.has(merch.product.id)) continue;

        const isTarget =
          targets.length === 0 ||
          targets.some((t) => lineMatchesTarget(line, t, colMap));
        if (isTarget) {
          qualifyingLines.push(line);
          totalQualifyingQty += line.quantity || 0;
        }
      }

      let bestTier = null;
      for (const tier of tiers) {
        if (
          totalQualifyingQty >= Number(tier.minQty || 0) &&
          (!bestTier || Number(tier.discount) > Number(bestTier.discount))
        ) {
          bestTier = tier;
        }
      }

      if (bestTier && Number(bestTier.discount) > 0) {
        const linesToDiscount =
          appliesTo === "all"
            ? lines.filter(
                (l) =>
                  l.merchandise?.__typename === "ProductVariant" &&
                  !(
                    l.merchandise.product?.id &&
                    excludedProducts.has(l.merchandise.product.id)
                  ),
              )
            : qualifyingLines;

        if (linesToDiscount.length > 0) {
          productCandidates.push({
            message:
              cfg.notice ||
              `${rule.name} (${bestTier.discount}% off ${bestTier.minQty}+ items)`,
            targets: linesToDiscount.map((l) => ({ cartLine: { id: l.id } })),
            value: {
              percentage: { value: Math.min(100, Number(bestTier.discount)) },
            },
          });
        }
      }
    }

    // 4. BOGO / BUY X GET Y
    if (rule.discountType === "buy_x_for_y_discount" && hasProductClass) {
      const buyItems = Array.isArray(cfg.buyItems) ? cfg.buyItems : [];
      const getItems = Array.isArray(cfg.getItems) ? cfg.getItems : [];
      const pct = Math.min(100, Math.max(1, Number(cfg.discountPercentage || 100)));

      if (buyItems.length > 0 && getItems.length > 0) {
        // Count total qualifying buy sets across all required buy items
        let unlockedSets = Infinity;
        for (const reqBuy of buyItems) {
          const reqQty = Math.max(1, Number(reqBuy.qty || 1));
          let inCartQty = 0;
          for (const line of lines) {
            if (lineMatchesTarget(line, reqBuy, colMap)) {
              inCartQty += line.quantity || 0;
            }
          }
          unlockedSets = Math.min(unlockedSets, Math.floor(inCartQty / reqQty));
        }

        if (unlockedSets > 0 && Number.isFinite(unlockedSets)) {
          const rewardTargets = [];
          for (const reqGet of getItems) {
            let remainingRewardQty = unlockedSets * Math.max(1, Number(reqGet.qty || 1));
            for (const line of lines) {
              if (remainingRewardQty <= 0) break;
              if (lineMatchesTarget(line, reqGet, colMap)) {
                const applyQty = Math.min(line.quantity || 0, remainingRewardQty);
                if (applyQty > 0) {
                  rewardTargets.push({
                    cartLine: { id: line.id, quantity: applyQty },
                  });
                  remainingRewardQty -= applyQty;
                }
              }
            }
          }

          if (rewardTargets.length > 0) {
            productCandidates.push({
              message:
                cfg.notice ||
                `${rule.name} (${pct === 100 ? "FREE" : `${pct}% off`})`,
              targets: rewardTargets,
              value: { percentage: { value: pct } },
            });
          }
        }
      }
    }

    // 5. BUNDLE DISCOUNT
    if (rule.discountType === "bundle" && hasProductClass) {
      const bundleItems = Array.isArray(cfg.items) ? cfg.items : [];
      const pricingMode = cfg.pricingMode || "percentage";
      const discountVal = Number(cfg.discountValue || 0);

      if (bundleItems.length >= 2 && discountVal > 0) {
        let bundleSets = Infinity;
        const matchedEntries = [];

        for (const reqItem of bundleItems) {
          const reqQty = Math.max(1, Number(reqItem.qty || 1));
          const matchingLine = lines.find(
            (l) =>
              l.merchandise?.__typename === "ProductVariant" &&
              (l.merchandise.product?.id === reqItem.productId ||
                (reqItem.variantId && l.merchandise.id === reqItem.variantId)),
          );
          if (!matchingLine || (matchingLine.quantity || 0) < reqQty) {
            bundleSets = 0;
            break;
          }
          bundleSets = Math.min(
            bundleSets,
            Math.floor((matchingLine.quantity || 0) / reqQty),
          );
          matchedEntries.push({ line: matchingLine, reqQty });
        }

        if (bundleSets > 0 && Number.isFinite(bundleSets)) {
          const targets = matchedEntries.map(({ line, reqQty }) => ({
            cartLine: { id: line.id, quantity: bundleSets * reqQty },
          }));

          if (pricingMode === "percentage") {
            productCandidates.push({
              message: cfg.notice || `${rule.name} (${discountVal}% Bundle Off)`,
              targets,
              value: { percentage: { value: Math.min(100, discountVal) } },
            });
          } else {
            // Compute exact bundle regular price for fixed_price or fixed_off
            let singleBundleRegular = 0;
            for (const { line, reqQty } of matchedEntries) {
              const unitPrice = parseFloat(
                line.cost?.amountPerQuantity?.amount || "0",
              );
              singleBundleRegular += unitPrice * reqQty;
            }
            const totalDiscountNeeded =
              pricingMode === "fixed_price"
                ? Math.max(0, (singleBundleRegular - discountVal) * bundleSets)
                : Math.min(singleBundleRegular * bundleSets, discountVal * bundleSets);

            if (totalDiscountNeeded > 0) {
              productCandidates.push({
                message: cfg.notice || `${rule.name} (Bundle Savings)`,
                targets,
                value: {
                  fixedAmount: {
                    amount: totalDiscountNeeded.toFixed(2),
                    appliesToEachItem: false,
                  },
                },
              });
            }
          }
        }
      }
    }
  }

  const operations = [];

  if (productCandidates.length > 0) {
    operations.push({
      productDiscountsAdd: {
        candidates: productCandidates,
        selectionStrategy: "ALL",
      },
    });
  }

  if (orderCandidates.length > 0) {
    operations.push({
      orderDiscountsAdd: {
        candidates: orderCandidates,
        selectionStrategy: "MAXIMUM",
      },
    });
  }

  return { operations };
}

/**
 * Evaluates active Free Shipping threshold rules on delivery options.
 */
export function evaluateDeliveryDiscounts(input) {
  const rawConfig = input?.discount?.metafield?.value;
  if (!rawConfig) return { operations: [] };

  let parsed;
  try {
    parsed = JSON.parse(rawConfig);
  } catch {
    return { operations: [] };
  }

  const discountClasses = input?.discount?.discountClasses || [];
  if (!discountClasses.includes("SHIPPING")) return { operations: [] };

  const rules = Array.isArray(parsed.rules) ? parsed.rules : [];
  const lines = input?.cart?.lines || [];
  const deliveryGroups = input?.cart?.deliveryGroups || [];
  const shopDate = input?.shop?.localTime?.date;

  if (rules.length === 0 || deliveryGroups.length === 0) {
    return { operations: [] };
  }

  const candidates = [];

  for (const rule of rules) {
    if (rule.discountType !== "free_shipping") continue;
    if (!isRuleActiveForDate(rule, shopDate)) continue;
    const cfg = rule.config || {};
    const threshold = Number(cfg.threshold || 0);
    if (threshold <= 0) continue;

    const excludedProducts = buildExcludedProductSet(rule);
    const eligibleSubtotal = computeAdjustedSubtotal(lines, excludedProducts);

    if (eligibleSubtotal >= threshold) {
      candidates.push({
        message: cfg.notice || `${rule.name} (Free Shipping)`,
        targets: deliveryGroups.map((g) => ({
          deliveryGroup: { id: g.id },
        })),
        value: { percentage: { value: 100 } },
      });
    }
  }

  if (candidates.length === 0) return { operations: [] };

  return {
    operations: [
      {
        deliveryDiscountsAdd: {
          candidates,
          selectionStrategy: "FIRST",
        },
      },
    ],
  };
}
