/**
 * OtterWP Sale Scheduler — Native Shopify Theme App Extension Runtime
 * Reads rules synced to $app:sale_scheduler Shop Metafields (zero extra API latency)
 * and syncs live cart progress bars, bulk tier tables, BOGO popups, and free-gift auto-add.
 */
(function () {
  "use strict";

  if (window.__wssStorefrontInit) return;
  window.__wssStorefrontInit = true;

  const dataEl = document.getElementById("wss-storefront-data");
  if (!dataEl) return;

  let boot;
  try {
    boot = JSON.parse(dataEl.textContent || "{}");
  } catch {
    return;
  }

  const payload = boot.rulesPayload || {};
  const display = boot.displaySettings || {};
  const embedSettings = boot.embedSettings || {};
  const rules = Array.isArray(payload.rules) ? payload.rules : [];
  const allPromos = Array.isArray(payload.activePromos)
    ? payload.activePromos
    : [];
  const currency = boot.currency || payload.currencyCode || "USD";

  const now = new Date();
  const activeRules = rules.filter((r) => {
    const start = new Date(r.startsAt);
    const end = new Date(r.endsAt);
    return !isNaN(start.getTime()) && !isNaN(end.getTime()) && now >= start && now <= end;
  });

  function getLivePromos() {
    const t = Date.now();
    return allPromos
      .filter((p) => {
        const s = new Date(p.startsAt).getTime();
        const e = new Date(p.endsAt).getTime();
        return Number.isFinite(s) && Number.isFinite(e) && t >= s && t < e;
      })
      .sort((a, b) => new Date(a.endsAt).getTime() - new Date(b.endsAt).getTime());
  }

  if (activeRules.length === 0 && getLivePromos().length === 0) return;

  function escapeHtml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function formatCountdownParts(msLeft) {
    const totalSec = Math.max(0, Math.floor(msLeft / 1000));
    const days = Math.floor(totalSec / 86400);
    const hours = Math.floor((totalSec % 86400) / 3600);
    const mins = Math.floor((totalSec % 3600) / 60);
    const secs = totalSec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return {
      days,
      hours: pad(hours),
      mins: pad(mins),
      secs: pad(secs),
      compact:
        days > 0
          ? `${days}d ${pad(hours)}h ${pad(mins)}m ${pad(secs)}s`
          : `${pad(hours)}h ${pad(mins)}m ${pad(secs)}s`,
    };
  }

  function formatMoney(amount) {
    try {
      return new Intl.NumberFormat(undefined, {
        style: "currency",
        currency,
      }).format(amount);
    } catch {
      return `${currency} ${Number(amount).toFixed(2)}`;
    }
  }

  function gidToNumericId(gid) {
    if (!gid) return null;
    const str = String(gid);
    const parts = str.split("/");
    const num = Number(parts[parts.length - 1]);
    return Number.isFinite(num) ? num : null;
  }

  function productGidFromItem(item) {
    return `gid://shopify/Product/${item.product_id}`;
  }

  function variantGidFromItem(item) {
    return `gid://shopify/ProductVariant/${item.variant_id}`;
  }

  function buildExcludedSet(rule) {
    const set = new Set();
    const cfg = rule.config || {};
    const colMap = rule.resolvedCollectionProductIds || {};
    (cfg.excludedProductIds || []).forEach((id) => set.add(id));
    (cfg.excludedCollectionIds || []).forEach((cid) => {
      (colMap[cid] || []).forEach((pid) => set.add(pid));
    });
    return set;
  }

  function computeEligibleSubtotal(cart, rule, skipVariantGid) {
    const excluded = buildExcludedSet(rule);
    let cents = 0;
    for (const item of cart.items || []) {
      const pGid = productGidFromItem(item);
      const vGid = variantGidFromItem(item);
      if (skipVariantGid && vGid === skipVariantGid) continue;
      if (excluded.has(pGid)) continue;
      cents += item.final_line_price || item.line_price || 0;
    }
    return cents / 100;
  }

  function renderProgressBars(cart) {
    const mounts = document.querySelectorAll(".wss-progress-bars-mount");
    if (mounts.length === 0) return;

    mounts.forEach((mount) => {
      const filter = mount.getAttribute("data-wss-bar-filter") || "all";
      const htmlParts = [];

      for (const rule of activeRules) {
        if (filter !== "all" && rule.discountType !== filter) continue;
        const cfg = rule.config || {};

        if (
          rule.discountType === "total_spend" &&
          display.totalSpendShowProgressBar !== false
        ) {
          const threshold = Number(cfg.threshold || 0);
          if (threshold <= 0) continue;
          const subtotal = computeEligibleSubtotal(cart, rule);
          const left = Math.max(0, threshold - subtotal);
          const pct = Math.min(100, Math.round((subtotal / threshold) * 100));
          const qualified = left <= 0;
          const discountLabel =
            cfg.amountType === "percentage"
              ? `${cfg.discountAmount}%`
              : formatMoney(cfg.discountAmount || 0);

          const template = qualified
            ? display.totalSpendQualifiedMessage ||
              "Congratulations! You've unlocked {total_spent_discount} off!"
            : display.totalSpendCustomHtml ||
              "Spend {amount_left} more to unlock {total_spent_discount} off!";

          const message = escapeHtml(template)
            .replace(
              /\{amount_left\}/g,
              `<strong>${escapeHtml(formatMoney(left))}</strong>`,
            )
            .replace(
              /\{total_needed\}/g,
              `<strong>${escapeHtml(formatMoney(threshold))}</strong>`,
            )
            .replace(
              /\{total_spent_discount\}/g,
              `<strong>${escapeHtml(discountLabel)}</strong>`,
            );

          const excludedSet = buildExcludedSet(rule);
          const hasExcludedInCart = (cart.items || []).some((it) =>
            excludedSet.has(productGidFromItem(it)),
          );
          const exclusionNote =
            hasExcludedInCart && display.totalSpendExclusionMessage
              ? `<p style="margin:6px 0 0;font-size:12px;opacity:0.75;">* ${escapeHtml(display.totalSpendExclusionMessage)}</p>`
              : "";

          htmlParts.push(`
            <div class="wss-bar-card" style="background:${escapeHtml(display.totalSpendBgColor || "#fff")};color:${escapeHtml(display.totalSpendTextColor || "#1f2937")};">
              <p class="wss-bar-message ${qualified ? "wss-bar-qualified" : ""}">${message}</p>
              <div class="wss-bar-track" style="background:${escapeHtml(display.totalSpendProgressBgColor || "#e5e7eb")};">
                <div class="wss-bar-fill" style="width:${pct}%;background:${escapeHtml(display.totalSpendProgressColor || "#16a34a")};"></div>
              </div>
              ${exclusionNote}
            </div>
          `);
        }

        if (
          rule.discountType === "free_products" &&
          display.freeProductShowProgressBar !== false
        ) {
          const threshold = Number(cfg.threshold || 0);
          if (threshold <= 0) continue;
          const subtotal = computeEligibleSubtotal(cart, rule, cfg.giftVariantId);
          const left = Math.max(0, threshold - subtotal);
          const pct = Math.min(100, Math.round((subtotal / threshold) * 100));
          const qualified = left <= 0;
          const giftName = cfg.giftTitle || "Free Gift";

          const template = qualified
            ? display.freeProductQualifiedMessage ||
              "Congratulations! Your FREE {free_product} is unlocked!"
            : display.freeProductCustomHtml ||
              "Spend {amount_left} more to get a FREE {free_product}!";

          const message = escapeHtml(template)
            .replace(
              /\{amount_left\}/g,
              `<strong>${escapeHtml(formatMoney(left))}</strong>`,
            )
            .replace(
              /\{free_product\}/g,
              `<strong>${escapeHtml(giftName)}</strong>`,
            );

          htmlParts.push(`
            <div class="wss-bar-card" style="background:${escapeHtml(display.freeProductBgColor || "#fff")};color:${escapeHtml(display.freeProductTextColor || "#1f2937")};">
              <p class="wss-bar-message ${qualified ? "wss-bar-qualified" : ""}">${message}</p>
              <div class="wss-bar-track" style="background:${escapeHtml(display.freeProductProgressBgColor || "#e5e7eb")};">
                <div class="wss-bar-fill" style="width:${pct}%;background:${escapeHtml(display.freeProductProgressColor || "#16a34a")};"></div>
              </div>
            </div>
          `);
        }

        if (
          rule.discountType === "free_shipping" &&
          display.freeShippingShowProgressBar !== false
        ) {
          const threshold = Number(cfg.threshold || 0);
          if (threshold <= 0) continue;
          const subtotal = computeEligibleSubtotal(cart, rule);
          const left = Math.max(0, threshold - subtotal);
          const pct = Math.min(100, Math.round((subtotal / threshold) * 100));
          const qualified = left <= 0;

          const template = qualified
            ? display.freeShippingQualifiedMessage || "You've unlocked FREE shipping!"
            : display.freeShippingCustomHtml || "Add {amount_left} more for FREE shipping!";

          const message = escapeHtml(template).replace(
            /\{amount_left\}/g,
            `<strong>${escapeHtml(formatMoney(left))}</strong>`,
          );

          htmlParts.push(`
            <div class="wss-bar-card" style="background:${escapeHtml(display.freeShippingBgColor || "#fff")};color:${escapeHtml(display.freeShippingTextColor || "#1f2937")};">
              <p class="wss-bar-message ${qualified ? "wss-bar-qualified" : ""}">${message}</p>
              <div class="wss-bar-track" style="background:${escapeHtml(display.freeShippingProgressBgColor || "#e5e7eb")};">
                <div class="wss-bar-fill" style="width:${pct}%;background:${escapeHtml(display.freeShippingProgressColor || "#2563eb")};"></div>
              </div>
            </div>
          `);
        }
      }

      mount.innerHTML = htmlParts.join("");
    });
  }

  function findProductQuantityInput() {
    return (
      document.querySelector('form[action*="/cart/add"] input[name="quantity"]:not([type="hidden"])') ||
      document.querySelector('quantity-input input[name="quantity"]') ||
      document.querySelector('input[name="quantity"]:not([type="hidden"])')
    );
  }

  function findProductAddForm() {
    return (
      document.querySelector('form[action*="/cart/add"][data-type="add-to-cart-form"]') ||
      document.querySelector('product-form form[action*="/cart/add"]') ||
      document.querySelector('form[action*="/cart/add"]')
    );
  }

  function getSelectedVariantNumericId(mount) {
    const form = findProductAddForm();
    const formVariantInput = form && form.querySelector('input[name="id"], select[name="id"]');
    if (formVariantInput && formVariantInput.value) {
      const parsed = Number(formVariantInput.value);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
    const attrId = Number(mount.getAttribute("data-wss-variant-id") || 0);
    return Number.isFinite(attrId) && attrId > 0 ? attrId : null;
  }

  function applyProductQuantity(qty) {
    const numQty = Math.max(1, Number(qty) || 1);
    const visibleInput = findProductQuantityInput();
    if (visibleInput) {
      visibleInput.value = String(numQty);
      visibleInput.dispatchEvent(new Event("input", { bubbles: true }));
      visibleInput.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    }
    // Theme has no visible quantity box: sync hidden quantity input on product form
    const form = findProductAddForm();
    if (form) {
      let hidden = form.querySelector('input[name="quantity"]');
      if (!hidden) {
        hidden = document.createElement("input");
        hidden.type = "hidden";
        hidden.name = "quantity";
        form.appendChild(hidden);
      }
      hidden.value = String(numQty);
    }
    return false;
  }

  function findMatchingBulkRule(productId) {
    if (!productId) return null;
    return (
      activeRules.find((r) => {
        if (r.discountType !== "bulk_discount") return false;
        const cfg = r.config || {};
        const excluded = buildExcludedSet(r);
        if (excluded.has(productId)) return false;
        const targets = cfg.targets || [];
        if (targets.length === 0) return true;
        const colMap = r.resolvedCollectionProductIds || {};
        return targets.some((t) => {
          if (t.type === "product") return t.id === productId;
          if (t.type === "collection") {
            return (colMap[t.id] || []).includes(productId);
          }
          return false;
        });
      }) || null
    );
  }

  function renderBulkTierTables() {
    let mounts = Array.from(document.querySelectorAll(".wss-bulk-tier-mount"));

    // Auto-mount above Add to Cart on product pages when the merchant hasn't
    // manually placed a Bulk Volume Tier Table block in Theme Editor
    if (
      mounts.length === 0 &&
      boot.currentProductId &&
      display.bulkDiscountDisplayStyle !== "none" &&
      findMatchingBulkRule(boot.currentProductId)
    ) {
      const anchor =
        findProductAddForm() ||
        document.querySelector("product-form") ||
        document.querySelector(".product-form__buttons") ||
        document.querySelector('button[name="add"]');
      if (anchor && anchor.parentElement) {
        const autoMount = document.createElement("div");
        autoMount.className = "wss-bulk-tier-mount";
        autoMount.setAttribute("data-wss-auto-mount", "1");
        autoMount.setAttribute("data-wss-product-id", boot.currentProductId);
        if (boot.currentVariantId) {
          autoMount.setAttribute(
            "data-wss-variant-id",
            String(boot.currentVariantId),
          );
        }
        if (typeof boot.currentProductPriceCents === "number") {
          autoMount.setAttribute(
            "data-wss-product-price",
            String(boot.currentProductPriceCents),
          );
        }
        autoMount.style.margin = "14px 0";
        anchor.parentElement.insertBefore(autoMount, anchor);
        mounts = [autoMount];
      }
    }

    if (mounts.length === 0) return;

    mounts.forEach((mount) => {
      const blockStyle = mount.getAttribute("data-wss-display-style") || "app_default";
      const displayStyle =
        blockStyle === "table" || blockStyle === "badges"
          ? blockStyle
          : display.bulkDiscountDisplayStyle || "table";

      if (displayStyle === "none") {
        mount.innerHTML = "";
        return;
      }

      const productId = mount.getAttribute("data-wss-product-id");
      const priceCents = Number(mount.getAttribute("data-wss-product-price") || 0);
      const unitPrice = priceCents / 100;

      const matchingRule = findMatchingBulkRule(productId);

      if (!matchingRule) {
        mount.innerHTML = "";
        return;
      }

      const tiers = ((matchingRule.config && matchingRule.config.tiers) || [])
        .slice()
        .sort((a, b) => Number(a.minQty) - Number(b.minQty));
      if (tiers.length === 0) return;

      const accent = escapeHtml(display.bulkAccentColor || "#008060");
      const highlightText = escapeHtml(display.bulkHighlightTextColor || "#ffffff");
      const bg = escapeHtml(display.bulkBgColor || "#ffffff");
      const text = escapeHtml(display.bulkTextColor || "#1f2937");
      const border = escapeHtml(display.bulkBorderColor || "#e5e7eb");
      const bestLabel = escapeHtml(display.bulkDiscountBestValueText || "Best Value");
      const showQuickAdd = display.bulkShowQuickAddButton !== false;
      const maxDiscount = Math.max(...tiers.map((t) => Number(t.discount || 0)));

      let selectedTier = tiers[0];

      const renderQuickAddMarkup = () => {
        if (!showQuickAdd) return "";
        const qty = Number(selectedTier.minQty);
        const pct = Number(selectedTier.discount);
        return `
          <div class="wss-bulk-footer">
            <span class="wss-bulk-hint" data-wss-bulk-hint>Click any tier to select quantity</span>
            <button
              type="button"
              class="wss-bulk-quick-add"
              data-wss-bulk-quick-add
              style="background:${accent};color:${highlightText};"
            >
              Add ${qty} to Cart (${pct}% OFF)
            </button>
          </div>
        `;
      };

      if (displayStyle === "badges") {
        const chipsHtml = tiers
          .map((t) => {
            const qty = Number(t.minQty);
            const pct = Number(t.discount);
            const isBest = pct === maxDiscount && tiers.length > 1;
            return `
              <button
                type="button"
                class="wss-bulk-chip"
                data-wss-min-qty="${qty}"
                data-wss-discount="${pct}"
                title="Click to select ${qty}+ items"
                style="background:${bg};color:${text};border-color:${border};"
              >
                <span>Buy ${qty}+ · ${pct}% OFF</span>
                ${
                  isBest
                    ? `<span class="wss-best-value-pill" style="background:${accent};color:${highlightText};margin-left:2px;">${bestLabel}</span>`
                    : ""
                }
              </button>
            `;
          })
          .join("");

        mount.innerHTML = `
          <div class="wss-tier-box" style="background:${bg};color:${text};border-color:${border};">
            <div class="wss-tier-header">
              <h4 class="wss-tier-title">${escapeHtml(display.bulkDiscountTitle || "Buy More, Save More")}</h4>
              <span class="wss-tier-badge" style="background:${accent};color:${highlightText};">${escapeHtml(display.bulkDiscountBadgeText || "Volume Discount")}</span>
            </div>
            <div class="wss-bulk-chips-wrap">${chipsHtml}</div>
            ${renderQuickAddMarkup()}
          </div>
        `;
      } else {
        const rowsHtml = tiers
          .map((t) => {
            const qty = Number(t.minQty);
            const pct = Number(t.discount);
            const isBest = pct === maxDiscount && tiers.length > 1;
            const discountedUnit = unitPrice * (1 - pct / 100);
            return `
              <tr
                class="wss-tier-row"
                data-wss-min-qty="${qty}"
                data-wss-discount="${pct}"
                role="button"
                tabindex="0"
                title="Click to set quantity to ${qty}"
              >
                <td>Buy <strong>${qty}+</strong></td>
                <td>
                  <strong>${pct}% OFF</strong>
                  ${
                    isBest
                      ? `<span class="wss-best-value-pill" style="background:${accent};color:${highlightText};">${bestLabel}</span>`
                      : ""
                  }
                </td>
                <td>${unitPrice > 0 ? escapeHtml(formatMoney(discountedUnit)) + " / ea" : "—"}</td>
              </tr>
            `;
          })
          .join("");

        mount.innerHTML = `
          <div class="wss-tier-box" style="background:${bg};color:${text};border-color:${border};">
            <div class="wss-tier-header">
              <h4 class="wss-tier-title">${escapeHtml(display.bulkDiscountTitle || "Buy More, Save More")}</h4>
              <span class="wss-tier-badge" style="background:${accent};color:${highlightText};">${escapeHtml(display.bulkDiscountBadgeText || "Volume Discount")}</span>
            </div>
            <table class="wss-tier-table">
              <thead>
                <tr><th>Quantity</th><th>Savings</th><th>Price Each</th></tr>
              </thead>
              <tbody>${rowsHtml}</tbody>
            </table>
            ${renderQuickAddMarkup()}
          </div>
        `;
      }

      const tierEls = mount.querySelectorAll("[data-wss-min-qty]");
      const quickAddBtn = mount.querySelector("[data-wss-bulk-quick-add]");
      const hintEl = mount.querySelector("[data-wss-bulk-hint]");

      const highlightForQuantity = (currentQty, explicitlyChosen) => {
        let matched = null;
        for (const t of tiers) {
          if (currentQty >= Number(t.minQty)) matched = t;
        }
        if (matched) selectedTier = matched;

        tierEls.forEach((el) => {
          const elQty = Number(el.getAttribute("data-wss-min-qty"));
          const isActive = matched && Number(matched.minQty) === elQty;
          el.classList.toggle("wss-tier-active", Boolean(isActive));
          if (el.classList.contains("wss-bulk-chip")) {
            el.style.background = isActive ? (display.bulkAccentColor || "#008060") : (display.bulkBgColor || "#ffffff");
            el.style.color = isActive ? (display.bulkHighlightTextColor || "#ffffff") : (display.bulkTextColor || "#1f2937");
            el.style.borderColor = isActive ? (display.bulkAccentColor || "#008060") : (display.bulkBorderColor || "#e5e7eb");
          } else {
            el.style.background = isActive ? `${display.bulkAccentColor || "#008060"}1a` : "";
          }
        });

        if (quickAddBtn) {
          const target = matched || selectedTier;
          quickAddBtn.textContent = `Add ${Number(target.minQty)} to Cart (${Number(target.discount)}% OFF)`;
        }
        if (hintEl && explicitlyChosen && matched) {
          hintEl.textContent = `Selected ${Number(matched.minQty)} items (${Number(matched.discount)}% OFF applied at checkout)`;
        }
      };

      const onTierActivate = (el) => {
        const qty = Number(el.getAttribute("data-wss-min-qty") || 1);
        applyProductQuantity(qty);
        highlightForQuantity(qty, true);
      };

      tierEls.forEach((el) => {
        el.addEventListener("click", () => onTierActivate(el));
        el.addEventListener("keydown", (ev) => {
          if (ev.key === "Enter" || ev.key === " ") {
            ev.preventDefault();
            onTierActivate(el);
          }
        });
      });

      // Live sync with theme quantity input if present
      const qtyInput = findProductQuantityInput();
      if (qtyInput) {
        highlightForQuantity(Number(qtyInput.value || 1), false);
        qtyInput.addEventListener("input", () => {
          highlightForQuantity(Number(qtyInput.value || 1), false);
        });
        qtyInput.addEventListener("change", () => {
          highlightForQuantity(Number(qtyInput.value || 1), false);
        });
      }

      // 1-click Add Tier Quantity to Cart (works even on themes without a quantity box!)
      if (quickAddBtn) {
        quickAddBtn.addEventListener("click", async () => {
          const variantNum = getSelectedVariantNumericId(mount);
          const qty = Math.max(1, Number(selectedTier.minQty || 1));
          if (!variantNum) return;

          quickAddBtn.disabled = true;
          quickAddBtn.textContent = `Adding ${qty} to cart…`;
          try {
            const res = await fetch("/cart/add.js", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                items: [{ id: variantNum, quantity: qty }],
              }),
            });
            if (res.ok) {
              quickAddBtn.textContent = `Added ${qty} to Cart!`;
              refreshFromCart();
              setTimeout(() => {
                quickAddBtn.disabled = false;
                quickAddBtn.textContent = `Add ${qty} to Cart (${Number(selectedTier.discount)}% OFF)`;
              }, 1600);
            } else {
              quickAddBtn.disabled = false;
              quickAddBtn.textContent = "Could not add — try again";
            }
          } catch {
            quickAddBtn.disabled = false;
            quickAddBtn.textContent = "Retry Add to Cart";
          }
        });
      }
    });
  }

  let giftSyncInFlight = false;
  async function syncAutoFreeGifts(cart) {
    if (embedSettings.enableAutoGift === false) return;
    if (giftSyncInFlight) return;
    for (const rule of activeRules) {
      if (rule.discountType !== "free_products") continue;
      const cfg = rule.config || {};
      if (cfg.autoAddToCart === false || !cfg.giftVariantId) continue;

      const giftVariantNumeric = gidToNumericId(cfg.giftVariantId);
      if (!giftVariantNumeric) continue;

      const subtotal = computeEligibleSubtotal(cart, rule, cfg.giftVariantId);
      const qualified = subtotal >= Number(cfg.threshold || 0);
      const giftLine = (cart.items || []).find(
        (i) => Number(i.variant_id) === giftVariantNumeric,
      );

      if (qualified && !giftLine) {
        giftSyncInFlight = true;
        try {
          await fetch("/cart/add.js", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              items: [
                {
                  id: giftVariantNumeric,
                  quantity: 1,
                  properties: { _wss_free_gift: rule.saleCode },
                },
              ],
            }),
          });
          setTimeout(refreshFromCart, 300);
        } finally {
          giftSyncInFlight = false;
        }
        return;
      }

      if (
        !qualified &&
        giftLine &&
        giftLine.properties &&
        giftLine.properties._wss_free_gift === rule.saleCode
      ) {
        giftSyncInFlight = true;
        try {
          await fetch("/cart/change.js", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ id: giftLine.key, quantity: 0 }),
          });
          setTimeout(refreshFromCart, 300);
        } finally {
          giftSyncInFlight = false;
        }
        return;
      }
    }
  }

  function checkBogoModal(cart) {
    if (
      display.bogoModalEnabled === false ||
      embedSettings.enableBogoModal === false
    ) {
      return;
    }
    const modalRoot = document.getElementById("wss-bogo-modal-root");
    if (!modalRoot || modalRoot.children.length > 0) return;

    let shown = [];
    try {
      const shownRaw = sessionStorage.getItem("wss_shown_bogo_popups") || "[]";
      shown = JSON.parse(shownRaw);
      if (!Array.isArray(shown)) shown = [];
    } catch {
      shown = [];
    }

    for (const rule of activeRules) {
      if (rule.discountType !== "buy_x_for_y_discount") continue;
      if (shown.includes(rule.saleCode)) continue;

      const cfg = rule.config || {};
      const colMap = rule.resolvedCollectionProductIds || {};
      const buyItems = Array.isArray(cfg.buyItems) ? cfg.buyItems : [];
      const getItems = Array.isArray(cfg.getItems) ? cfg.getItems : [];
      if (buyItems.length === 0 || getItems.length === 0) continue;

      const matchesAnyTarget = (item, targets) => {
        const pGid = productGidFromItem(item);
        const vGid = variantGidFromItem(item);
        return targets.some((t) => {
          if (t.type === "variant") return vGid === t.id;
          if (t.type === "product") {
            if (pGid !== t.id) return false;
            if (Array.isArray(t.variantIds) && t.variantIds.length > 0) {
              return t.variantIds.includes(vGid);
            }
            return true;
          }
          if (t.type === "collection") {
            return (colMap[t.id] || []).includes(pGid);
          }
          return false;
        });
      };

      const buyConditionType = cfg.buyConditionType || "quantity";
      const requiredBuyQty = Math.max(
        1,
        Number(cfg.buyQuantity || buyItems[0]?.qty || 1),
      );
      const requiredBuyAmount = Math.max(0, Number(cfg.buyAmount || 0));
      const rewardQty = Math.max(
        1,
        Number(cfg.getQuantity || getItems[0]?.qty || 1),
      );

      let qualifyingBuyQty = 0;
      let qualifyingBuyCents = 0;
      let getItemsInCartQty = 0;
      let overlapQty = 0;

      for (const item of cart.items || []) {
        const isBuy = matchesAnyTarget(item, buyItems);
        const isGet = matchesAnyTarget(item, getItems);
        if (isBuy) {
          qualifyingBuyQty += item.quantity || 0;
          qualifyingBuyCents += item.final_line_price || item.line_price || 0;
        }
        if (isGet) {
          getItemsInCartQty += item.quantity || 0;
        }
        if (isBuy && isGet) {
          overlapQty += item.quantity || 0;
        }
      }

      const hasBuyInCart =
        buyConditionType === "amount"
          ? requiredBuyAmount > 0 &&
            qualifyingBuyCents / 100 >= requiredBuyAmount
          : qualifyingBuyQty >= requiredBuyQty;

      // If Buy & Get target the same product (e.g., Buy 1 Get 1 Free on Product A),
      // trigger popup when shopper has added the Buy qty (1) but hasn't added the Get qty (2nd) yet!
      const hasGetInCart =
        overlapQty > 0
          ? getItemsInCartQty >= requiredBuyQty + rewardQty
          : getItemsInCartQty >= rewardQty;

      if (hasBuyInCart && !hasGetInCart) {
        shown.push(rule.saleCode);
        try {
          sessionStorage.setItem("wss_shown_bogo_popups", JSON.stringify(shown));
        } catch {
          // ignore storage restrictions
        }

        const reward = getItems[0];
        const rawRewardVariant =
          reward.variantId ||
          (Array.isArray(reward.variantIds) ? reward.variantIds[0] : null) ||
          (reward.type === "variant" ? reward.id : null);
        const rewardVariantNum = gidToNumericId(rawRewardVariant);
        const effectType = cfg.discountEffectType || "free";
        const pct = Number(cfg.discountPercentage || 100);
        const amtOff = Number(cfg.discountAmountOff || 0);
        const offerLabel =
          effectType === "amount" && amtOff > 0
            ? `${formatMoney(amtOff)} OFF`
            : effectType === "free" || pct >= 100
              ? "FREE"
              : `${pct}% OFF`;
        const rewardImgHtml = reward.imageUrl
          ? `<img src="${escapeHtml(reward.imageUrl)}" alt="${escapeHtml(reward.title || "Reward")}" style="width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid #e5e7eb;flex-shrink:0;" />`
          : "";

        modalRoot.innerHTML = `
          <div class="wss-modal-overlay" role="dialog" aria-modal="true">
            <div class="wss-modal-dialog">
              <button type="button" class="wss-modal-close" aria-label="Close">&times;</button>
              <h3 style="margin:0 0 10px;">${escapeHtml(display.bogoModalTitle || "Claim Your BOGO Deal!")}</h3>
              <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
                ${rewardImgHtml}
                <p style="margin:0;color:#4b5563;font-size:14px;line-height:1.45;">
                  You unlocked <strong>${rewardQty > 1 ? `${rewardQty}× ` : ""}${escapeHtml(offerLabel)}</strong> on <strong>${escapeHtml(reward.title || "your reward item")}</strong>!
                  ${
                    rewardVariantNum
                      ? "Click below to add it directly to your cart — your discount applies automatically at checkout."
                      : "Add it to your cart and your discount applies automatically at checkout."
                  }
                </p>
              </div>
              <button type="button" class="wss-modal-cta" id="wss-bogo-claim-btn">
                ${rewardVariantNum ? `Add ${escapeHtml(reward.title || "Reward")} to Cart (${escapeHtml(offerLabel)})` : "Got it, Shop Reward"}
              </button>
            </div>
          </div>
        `;

        const close = () => {
          modalRoot.innerHTML = "";
        };
        modalRoot.querySelector(".wss-modal-close")?.addEventListener("click", close);
        modalRoot
          .querySelector("#wss-bogo-claim-btn")
          ?.addEventListener("click", async (ev) => {
            if (!rewardVariantNum) {
              close();
              return;
            }
            const btn = ev.currentTarget;
            btn.disabled = true;
            btn.textContent = "Adding to cart…";
            try {
              await fetch("/cart/add.js", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  items: [{ id: rewardVariantNum, quantity: rewardQty }],
                }),
              });
              btn.textContent = "Added! Discount applied at checkout";
              setTimeout(() => {
                close();
                refreshFromCart();
              }, 700);
            } catch {
              btn.disabled = false;
              btn.textContent = "Retry Add to Cart";
            }
          });
        break;
      }
    }
  }

  async function refreshFromCart() {
    try {
      const res = await fetch("/cart.js", { credentials: "same-origin" });
      if (!res.ok) return;
      const cart = await res.json();
      renderProgressBars(cart);
      await syncAutoFreeGifts(cart);
      checkBogoModal(cart);
    } catch {
      // ignore offline/preview errors
    }
  }

  function renderPromoBadges() {
    const mounts = document.querySelectorAll(".wss-promo-badge-mount");
    if (mounts.length === 0) return;

    const livePromos = getLivePromos();

    mounts.forEach((mount) => {
      const productId = mount.getAttribute("data-wss-product-id");
      if (!productId) return;
      const badges = [];

      // Product-level Amount Off Products / Auto Sale badges
      for (const promo of livePromos) {
        if (
          promo.discountType !== "simple" &&
          promo.discountType !== "ai_create_sale"
        ) {
          continue;
        }
        if (
          Array.isArray(promo.productIds) &&
          promo.productIds.includes(productId)
        ) {
          badges.push({
            text: promo.badgeLabel || `Sale · ${promo.offerSummary}`,
            bg: display.saleBadgeBgColor || "#dc2626",
            color: display.saleBadgeTextColor || "#ffffff",
          });
        }
      }

      for (const rule of activeRules) {
        const cfg = rule.config || {};
        const colMap = rule.resolvedCollectionProductIds || {};
        const matchesItem = (t) =>
          (t.type === "product" && t.id === productId) ||
          (t.type === "collection" && (colMap[t.id] || []).includes(productId));

        if (rule.discountType === "buy_x_for_y_discount") {
          const isBuy = (cfg.buyItems || []).some(matchesItem);
          const isGet = (cfg.getItems || []).some(matchesItem);
          if (isBuy) {
            badges.push({
              text: display.bogoProductBadgeBuyText || "Buy to unlock BOGO deal!",
              bg: display.bogoBadgeBgColor || "#dc2626",
              color: display.bogoBadgeTextColor || "#ffffff",
            });
          } else if (isGet) {
            badges.push({
              text: display.bogoProductBadgeGetText || "Eligible for BOGO discount!",
              bg: display.bogoBadgeBgColor || "#dc2626",
              color: display.bogoBadgeTextColor || "#ffffff",
            });
          }
        } else if (rule.discountType === "bulk_discount") {
          const excluded = buildExcludedSet(rule);
          const targets = cfg.targets || [];
          const eligible =
            !excluded.has(productId) &&
            (targets.length === 0 || targets.some(matchesItem));
          if (eligible) {
            badges.push({
              text: display.bulkDiscountBadgeText || "Volume Discount Available",
              bg: display.bulkAccentColor || "#008060",
              color: "#ffffff",
            });
          }
        } else if (rule.discountType === "bundle") {
          if ((cfg.items || []).some((i) => i.productId === productId)) {
            badges.push({
              text: `Bundle Deal: ${rule.name}`,
              bg: "#db2777",
              color: "#ffffff",
            });
          }
        }
      }

      mount.innerHTML = badges
        .map(
          (b) =>
            `<span class="wss-promo-badge" style="background:${escapeHtml(b.bg)};color:${escapeHtml(b.color)};margin-right:6px;">${escapeHtml(b.text)}</span>`,
        )
        .join("");
    });
  }

  let announcementBarEl = null;

  function pickAnnouncementPromo(livePromos) {
    if (livePromos.length === 0) return null;
    if (boot.currentProductId) {
      const specific = livePromos.find(
        (p) =>
          Array.isArray(p.productIds) &&
          p.productIds.includes(boot.currentProductId),
      );
      if (specific) return specific;
    }
    return livePromos[0];
  }

  function pickCountdownPromo(livePromos, productId) {
    if (livePromos.length === 0) return null;
    if (productId) {
      const exact = livePromos.find(
        (p) => Array.isArray(p.productIds) && p.productIds.includes(productId),
      );
      if (exact) return exact;
      const storewide = livePromos.find(
        (p) => Array.isArray(p.productIds) && p.productIds.includes("*"),
      );
      return storewide || null;
    }
    return livePromos[0];
  }

  function renderAnnouncementBar() {
    if (
      display.announcementBarEnabled === false ||
      embedSettings.enableAnnouncementBar === false
    ) {
      return;
    }
    const livePromos = getLivePromos();
    const promo = pickAnnouncementPromo(livePromos);
    if (!promo) {
      if (announcementBarEl) {
        announcementBarEl.remove();
        announcementBarEl = null;
      }
      return;
    }

    const dismissKey = `wss_dismissed_bar_${promo.id}`;
    try {
      if (sessionStorage.getItem(dismissKey) === "1") return;
    } catch {
      // ignore storage restrictions
    }

    const msLeft = new Date(promo.endsAt).getTime() - Date.now();
    if (msLeft <= 0) {
      if (announcementBarEl) {
        announcementBarEl.remove();
        announcementBarEl = null;
      }
      return;
    }

    const parts = formatCountdownParts(msLeft);

    if (!announcementBarEl) {
      const bar = document.createElement("div");
      bar.className = "wss-announcement-bar";
      bar.style.background = display.announcementBarBgColor || "#111827";
      bar.style.color = display.announcementBarTextColor || "#ffffff";

      const template =
        display.announcementBarTemplate ||
        "{campaign_name} — {offer_summary} · Ends in {countdown}";
      const renderedText = escapeHtml(template)
        .replace(
          /\{campaign_name\}/g,
          `<strong>${escapeHtml(promo.name)}</strong>`,
        )
        .replace(
          /\{offer_summary\}/g,
          `<span>${escapeHtml(promo.offerSummary)}</span>`,
        )
        .replace(
          /\{countdown\}/g,
          `<span class="wss-announcement-countdown" data-wss-bar-timer style="color:${escapeHtml(display.announcementBarAccentColor || "#f59e0b")};">${parts.compact}</span>`,
        )
        .replace(
          /\{code\}/g,
          promo.discountCode
            ? `<strong>${escapeHtml(promo.discountCode)}</strong>`
            : "",
        );

      const codeChip = promo.discountCode
        ? `<button type="button" class="wss-announcement-code-btn" data-wss-copy-code="${escapeHtml(promo.discountCode)}" style="color:${escapeHtml(display.announcementBarAccentColor || "#f59e0b")};">Code: ${escapeHtml(promo.discountCode)} · Copy</button>`
        : "";

      const closeBtn =
        display.announcementBarDismissible !== false
          ? `<button type="button" class="wss-announcement-close" aria-label="Dismiss announcement">&times;</button>`
          : "";

      bar.innerHTML = `<span class="wss-announcement-text">${renderedText}</span>${codeChip}${closeBtn}`;

      const copyBtn = bar.querySelector("[data-wss-copy-code]");
      if (copyBtn) {
        copyBtn.addEventListener("click", () => {
          const code = copyBtn.getAttribute("data-wss-copy-code") || "";
          if (navigator.clipboard && code) {
            navigator.clipboard.writeText(code).catch(() => {});
          }
          copyBtn.textContent = `Copied ${code}!`;
          setTimeout(() => {
            copyBtn.textContent = `Code: ${code} · Copy`;
          }, 1800);
        });
      }

      const dismissBtn = bar.querySelector(".wss-announcement-close");
      if (dismissBtn) {
        dismissBtn.addEventListener("click", () => {
          try {
            sessionStorage.setItem(dismissKey, "1");
          } catch {
            // ignore
          }
          bar.remove();
          announcementBarEl = null;
        });
      }

      document.body.prepend(bar);
      announcementBarEl = bar;
    } else {
      const timerSpan = announcementBarEl.querySelector("[data-wss-bar-timer]");
      if (timerSpan) timerSpan.textContent = parts.compact;
    }
  }

  function renderCountdownTimers() {
    if (display.countdownEnabled === false) return;
    const mounts = document.querySelectorAll(".wss-countdown-timer-mount");
    if (mounts.length === 0) return;

    const livePromos = getLivePromos();

    mounts.forEach((mount) => {
      const productId = mount.getAttribute("data-wss-product-id") || boot.currentProductId || null;
      const style = mount.getAttribute("data-wss-style") || "cards";
      const labelOverride = (mount.getAttribute("data-wss-label") || "").trim();
      const promo = pickCountdownPromo(livePromos, productId);

      if (!promo) {
        mount.innerHTML = "";
        return;
      }

      const msLeft = new Date(promo.endsAt).getTime() - Date.now();
      if (msLeft <= 0) {
        mount.innerHTML = "";
        return;
      }

      const parts = formatCountdownParts(msLeft);
      const heading =
        labelOverride ||
        `${promo.name} · ${display.countdownLabel || "Sale ends in"}`;
      const bg = display.countdownBgColor || "#fef2f2";
      const text = display.countdownTextColor || "#991b1b";
      const accent = display.countdownAccentColor || "#dc2626";

      if (style === "inline") {
        mount.innerHTML = `
          <div class="wss-countdown-inline" style="background:${escapeHtml(bg)};color:${escapeHtml(text)};">
            <span>${escapeHtml(heading)}:</span>
            <strong style="color:${escapeHtml(accent)};">${parts.compact}</strong>
            ${promo.discountCode ? `<span style="opacity:0.85;">(Code: <strong>${escapeHtml(promo.discountCode)}</strong>)</span>` : ""}
          </div>
        `;
      } else {
        mount.innerHTML = `
          <div class="wss-countdown-card" style="background:${escapeHtml(bg)};color:${escapeHtml(text)};">
            <div class="wss-countdown-header">
              <p class="wss-countdown-heading">${escapeHtml(heading)}</p>
              <span style="font-size:12px;font-weight:600;color:${escapeHtml(accent)};">${escapeHtml(promo.offerSummary)}${promo.discountCode ? ` · Code: ${escapeHtml(promo.discountCode)}` : ""}</span>
            </div>
            <div class="wss-countdown-grid">
              <div class="wss-countdown-unit">
                <span class="wss-countdown-num" style="color:${escapeHtml(accent)};">${parts.days}</span>
                <span class="wss-countdown-lbl">Days</span>
              </div>
              <div class="wss-countdown-unit">
                <span class="wss-countdown-num" style="color:${escapeHtml(accent)};">${parts.hours}</span>
                <span class="wss-countdown-lbl">Hrs</span>
              </div>
              <div class="wss-countdown-unit">
                <span class="wss-countdown-num" style="color:${escapeHtml(accent)};">${parts.mins}</span>
                <span class="wss-countdown-lbl">Min</span>
              </div>
              <div class="wss-countdown-unit">
                <span class="wss-countdown-num" style="color:${escapeHtml(accent)};">${parts.secs}</span>
                <span class="wss-countdown-lbl">Sec</span>
              </div>
            </div>
          </div>
        `;
      }
    });
  }

  function computePreviewSalePrice(promo, productId, fallbackRegular) {
    if (
      (promo.discountType !== "simple" &&
        promo.discountType !== "ai_create_sale") ||
      promo.deliveryMode === "catalog_price" ||
      promo.discountMethod === "code"
    ) {
      return null;
    }

    const mapped =
      productId && promo.itemPrices && promo.itemPrices[productId]
        ? promo.itemPrices[productId]
        : null;
    if (
      mapped &&
      mapped.regularPrice > 0 &&
      mapped.salePrice >= 0 &&
      mapped.salePrice < mapped.regularPrice
    ) {
      return {
        regularPrice: mapped.regularPrice,
        salePrice: mapped.salePrice,
      };
    }

    const reg = Number(fallbackRegular || 0);
    const val = Number(promo.discountValue || 0);
    if (reg <= 0 || val <= 0) return null;

    let sale = reg;
    if (promo.discountMode === "percentage") {
      sale = reg * (1 - Math.min(100, val) / 100);
    } else if (promo.discountMode === "fixed_off") {
      sale = Math.max(0, reg - val);
    } else if (promo.discountMode === "set_price") {
      sale = Math.max(0, val);
    } else {
      return null;
    }
    sale = Math.round(sale * 100) / 100;
    if (sale >= reg) return null;
    return { regularPrice: reg, salePrice: sale };
  }

  function parseDisplayedPrice(text) {
    if (!text) return 0;
    const cleaned = String(text).replace(/[^0-9.,]/g, "");
    if (!cleaned) return 0;
    // Handle standard decimal prices like 699.95 or 1,299.00
    const normalized =
      cleaned.includes(".") && cleaned.includes(",")
        ? cleaned.replace(/,/g, "")
        : cleaned.includes(",") && !cleaned.includes(".")
          ? cleaned.replace(",", ".")
          : cleaned;
    const num = parseFloat(normalized);
    return Number.isFinite(num) ? num : 0;
  }

  function applyPricePreviewToElement(priceEl, salePrice, showAutoNote) {
    if (!priceEl || priceEl.getAttribute("data-wss-price-applied") === "1") {
      return;
    }
    priceEl.setAttribute("data-wss-price-applied", "1");
    priceEl.classList.add("wss-compare-strike");

    const saleColor = display.salePriceColor || "#dc2626";
    const saleSpan = document.createElement("span");
    saleSpan.className = "wss-live-sale-price";
    saleSpan.style.color = saleColor;
    saleSpan.textContent = formatMoney(salePrice);
    priceEl.insertAdjacentElement("afterend", saleSpan);

    if (showAutoNote) {
      const noteSpan = document.createElement("span");
      noteSpan.className = "wss-live-sale-note";
      noteSpan.style.color = saleColor;
      noteSpan.textContent = "Sale price · Applied in cart";
      saleSpan.insertAdjacentElement("afterend", noteSpan);
    }
  }

  function renderStorefrontSaleBadgesAndPrices() {
    const showBadges =
      display.storefrontShowSaleBadges !== false &&
      embedSettings.enableSaleBadges !== false;
    const showPrices =
      display.storefrontShowSalePrices !== false &&
      embedSettings.enableSalePrices !== false;

    if (!showBadges && !showPrices) return;

    const livePromos = getLivePromos();
    if (livePromos.length === 0) return;

    const badgeBg = display.saleBadgeBgColor || "#dc2626";
    const badgeColor = display.saleBadgeTextColor || "#ffffff";

    // Priority helper: simple/amount-off-products first, then BOGO, then Bulk
    const promoPriority = (p) => {
      if (p.discountType === "simple" || p.discountType === "ai_create_sale") {
        return 1;
      }
      if (p.discountType === "buy_x_for_y_discount") return 2;
      if (p.discountType === "bulk_discount") return 3;
      return 4;
    };

    const sortedProductPromos = livePromos
      .filter(
        (p) =>
          p.discountType === "simple" ||
          p.discountType === "ai_create_sale" ||
          p.discountType === "buy_x_for_y_discount" ||
          p.discountType === "bulk_discount",
      )
      .slice()
      .sort((a, b) => promoPriority(a) - promoPriority(b));

    // 1. Current Product Page (automatic badge + live sale price preview)
    if (boot.currentProductId) {
      const matchingPromos = sortedProductPromos.filter(
        (p) =>
          Array.isArray(p.productIds) &&
          p.productIds.includes(boot.currentProductId),
      );

      if (matchingPromos.length > 0) {
        const primaryPromo = matchingPromos[0];

        // Auto-inject Sale badge on product page if merchant didn't manually place a Promo Badges block
        if (
          showBadges &&
          !document.querySelector(".wss-promo-badge-mount") &&
          !document.querySelector("[data-wss-auto-product-badge]")
        ) {
          const titleEl =
            document.querySelector(".product__title h1") ||
            document.querySelector(".product__title") ||
            document.querySelector(".product-title") ||
            document.querySelector("main h1");
          if (titleEl && titleEl.parentElement) {
            const wrap = document.createElement("div");
            wrap.className = "wss-auto-product-badge-wrap";
            wrap.setAttribute("data-wss-auto-product-badge", "1");
            const badge = document.createElement("span");
            badge.className = "wss-promo-badge";
            badge.style.background = badgeBg;
            badge.style.color = badgeColor;
            badge.textContent =
              primaryPromo.badgeLabel || `Sale · ${primaryPromo.offerSummary}`;
            wrap.appendChild(badge);
            titleEl.parentElement.insertBefore(wrap, titleEl);
          }
        }

        // Show live crossed-out sale price preview for Native Automatic Amount Off Products
        if (showPrices) {
          const simplePromo = matchingPromos.find(
            (p) =>
              (p.discountType === "simple" ||
                p.discountType === "ai_create_sale") &&
              p.deliveryMode !== "catalog_price" &&
              p.discountMethod !== "code",
          );
          if (simplePromo) {
            const bootRegular =
              typeof boot.currentProductPriceCents === "number"
                ? boot.currentProductPriceCents / 100
                : 0;
            const preview = computePreviewSalePrice(
              simplePromo,
              boot.currentProductId,
              bootRegular,
            );
            if (preview) {
              const priceEl =
                document.querySelector(
                  ".product__info-wrapper .price-item--regular",
                ) ||
                document.querySelector(
                  ".product-info .price-item--regular",
                ) ||
                document.querySelector(
                  '[id^="price-template"] .price-item--regular',
                ) ||
                document.querySelector("product-price .price") ||
                document.querySelector("main .price-item--regular") ||
                document.querySelector("main product-price span.price") ||
                document.querySelector("[data-product-price]") ||
                document.querySelector(".product__price");
              if (priceEl) {
                applyPricePreviewToElement(priceEl, preview.salePrice, true);
              }
            }
          }
        }
      }
    }

    // 2. Collection / Homepage / Search Product Cards (matched by product handle)
    const handleLookup = new Map();
    for (const promo of sortedProductPromos) {
      const handles = promo.productHandles || {};
      for (const [handle, pid] of Object.entries(handles)) {
        const key = String(handle).toLowerCase();
        if (!handleLookup.has(key)) {
          handleLookup.set(key, { promo, productId: pid, simplePromo: null });
        }
        if (
          (promo.discountType === "simple" ||
            promo.discountType === "ai_create_sale") &&
          promo.deliveryMode !== "catalog_price" &&
          promo.discountMethod !== "code"
        ) {
          const entry = handleLookup.get(key);
          if (!entry.simplePromo) entry.simplePromo = promo;
        }
      }
    }

    if (handleLookup.size === 0) return;

    const processedCards = new WeakSet();
    const productLinks = document.querySelectorAll('a[href*="/products/"]');

    productLinks.forEach((link) => {
      // Skip product-detail info, cart pages/drawers, navigation, headers, footers, and predictive search
      if (
        boot.currentTemplate === "cart" ||
        link.closest(
          ".product__info-wrapper, .product-info, product-info, cart-drawer, cart-drawer-component, cart-items, cart-items-component, .cart-drawer, .cart-items, .cart-item, .cart__items, [id*='cart'], [id*='Cart'], header, nav, footer, predictive-search, .predictive-search, .menu-drawer",
        )
      ) {
        return;
      }
      const href = link.getAttribute("href") || "";
      const match = href.match(/\/products\/([^/?#]+)/i);
      if (!match) return;
      const handle = decodeURIComponent(match[1]).toLowerCase();
      const hit = handleLookup.get(handle);
      if (!hit) return;

      // Only attach badges/price previews to real product grid cards (never bare text/cart links)
      const card = link.closest(
        ".card-wrapper, .product-card-wrapper, product-card, .product-card, .product-grid__item, .grid__item, .card",
      );
      if (!card || processedCards.has(card)) return;
      processedCards.add(card);

      if (showBadges && !card.querySelector(".wss-card-sale-badge")) {
        const mediaWrap =
          card.querySelector(
            ".card__inner, .card__media, .card-gallery, .product-card__media, .product-card__image-wrapper, .media",
          ) || card;
        if (mediaWrap) {
          const computedPos = window.getComputedStyle(mediaWrap).position;
          if (!computedPos || computedPos === "static") {
            mediaWrap.style.position = "relative";
          }
          const badge = document.createElement("span");
          badge.className = "wss-card-sale-badge";
          badge.style.background = badgeBg;
          badge.style.color = badgeColor;
          badge.textContent =
            hit.promo.badgeLabel || `Sale · ${hit.promo.offerSummary}`;
          mediaWrap.appendChild(badge);
        }
      }

      if (showPrices && hit.simplePromo) {
        const cardPriceEl =
          card.querySelector(".price-item--regular") ||
          card.querySelector(".price__regular .price-item") ||
          card.querySelector("product-price .price") ||
          card.querySelector(".price") ||
          card.querySelector("[data-product-price]") ||
          card.querySelector(".product-card__price");
        if (cardPriceEl) {
          const parsedReg = parseDisplayedPrice(cardPriceEl.textContent);
          const preview = computePreviewSalePrice(
            hit.simplePromo,
            hit.productId,
            parsedReg,
          );
          if (preview) {
            applyPricePreviewToElement(cardPriceEl, preview.salePrice, false);
          }
        }
      }
    });
  }

  // Initial storefront render
  renderAnnouncementBar();
  renderCountdownTimers();
  renderPromoBadges();
  renderStorefrontSaleBadgesAndPrices();
  renderBulkTierTables();
  if (activeRules.length > 0) {
    refreshFromCart();
  }

  // Live 1-second countdown ticker (auto-hides banners & timers and stops once all sales expire)
  if (getLivePromos().length > 0) {
    const countdownTimer = setInterval(() => {
      renderAnnouncementBar();
      renderCountdownTimers();
      if (getLivePromos().length === 0) {
        clearInterval(countdownTimer);
      }
    }, 1000);
  }

  // Re-evaluate automatically whenever theme code calls /cart/add.js, /cart/change.js, or /cart/update.js
  if (typeof window.fetch === "function" && !window.__wssFetchWrapped) {
    window.__wssFetchWrapped = true;
    const originalFetch = window.fetch;
    window.fetch = function (...args) {
      const reqUrl = typeof args[0] === "string" ? args[0] : args[0]?.url || "";
      const promise = originalFetch.apply(this, args);
      if (/\/cart\/(add|change|update|clear)\.js/i.test(reqUrl)) {
        promise.then(() => setTimeout(refreshFromCart, 250)).catch(() => {});
      }
      return promise;
    };
  }
})();
