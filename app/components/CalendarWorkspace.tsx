import { useEffect, useMemo, useRef, useState } from "react";
import { useAppBridge } from "@shopify/app-bridge-react";
import FullCalendar from "@fullcalendar/react";
import dayGridPlugin from "@fullcalendar/daygrid";
import timeGridPlugin from "@fullcalendar/timegrid";
import interactionPlugin from "@fullcalendar/interaction";
import listPlugin from "@fullcalendar/list";
import type {
  DatesSetArg,
  DayCellContentArg,
  EventContentArg,
  EventDropArg,
  EventMountArg,
} from "@fullcalendar/core";
import type { DateClickArg, EventResizeDoneArg } from "@fullcalendar/interaction";
import { Banner, BlockStack, Button, InlineStack, Text } from "@shopify/polaris";
import { buildConflictMap, type CampaignConflict } from "../lib/conflicts";
import { downloadAuthenticatedCsv } from "../lib/download-csv.client";
import { buildRetailHolidaysMap } from "../lib/holidays";
import {
  DISCOUNT_TYPE_META,
  type CampaignDTO,
  type DiscountMethod,
  type DiscountType,
  type SidekickPrefill,
} from "../lib/types";
import { CampaignAnalyticsModal } from "./CampaignAnalyticsModal";
import { DynamicSaleModal } from "./DynamicSaleModal";
import { SaleTypeModal } from "./SaleTypeModal";
import { SimpleSaleModal } from "./SimpleSaleModal";

interface CalendarWorkspaceProps {
  campaigns: CampaignDTO[];
  currencyCode: string;
  initialShowHolidays?: boolean;
  onRefresh: () => void;
}

interface ContextMenuState {
  x: number;
  y: number;
  campaign?: CampaignDTO;
  dateIso?: string;
}

function getCampaignThumbnails(c: CampaignDTO): string[] {
  const urls: string[] = [];
  const pushUnique = (u?: unknown) => {
    if (typeof u === "string" && u.trim() && !urls.includes(u.trim())) {
      urls.push(u.trim());
    }
  };

  for (const item of c.items ?? []) {
    pushUnique(item.imageUrl);
  }

  const cfg = (c.config ?? {}) as Record<string, unknown>;
  const scanArray = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (entry && typeof entry === "object") {
        pushUnique((entry as { imageUrl?: string }).imageUrl);
      }
    }
  };

  scanArray(cfg.buyItems);
  scanArray(cfg.getItems);
  scanArray(cfg.items);
  scanArray(cfg.targets);
  pushUnique(cfg.giftImageUrl);

  return urls;
}

function toLocalDateStr(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(d: Date, days: number): Date {
  const next = new Date(d.getTime());
  next.setDate(next.getDate() + days);
  return next;
}

export function CalendarWorkspace({
  campaigns,
  currencyCode,
  initialShowHolidays = true,
  onRefresh,
}: CalendarWorkspaceProps) {
  const shopify = useAppBridge();
  const [mounted, setMounted] = useState(false);
  const calendarRef = useRef<FullCalendar | null>(null);
  const nowDate = useMemo(() => new Date(), []);
  const [viewedMonth, setViewedMonth] = useState<number>(nowDate.getMonth());
  const [viewedYear, setViewedYear] = useState<number>(nowDate.getFullYear());
  const [monthPicker, setMonthPicker] = useState<{
    x: number;
    y: number;
    year: number;
  } | null>(null);
  const [showHolidays, setShowHolidays] = useState(initialShowHolidays);

  const shortMonthNames = useMemo(
    () => [
      "Jan",
      "Feb",
      "Mar",
      "Apr",
      "May",
      "Jun",
      "Jul",
      "Aug",
      "Sep",
      "Oct",
      "Nov",
      "Dec",
    ],
    [],
  );

  const handleJumpToMonthYear = (nextYear: number, nextMonth: number) => {
    setViewedYear(nextYear);
    setViewedMonth(nextMonth);
    setMonthPicker(null);
    const api = calendarRef.current?.getApi();
    if (api) {
      api.gotoDate(new Date(nextYear, nextMonth, 1));
    }
  };
  const [enabledTypes, setEnabledTypes] = useState<Record<DiscountType, boolean>>({
    simple: true,
    buy_x_for_y_discount: true,
    bulk_discount: true,
    total_spend: true,
    free_products: true,
    free_shipping: true,
    bundle: true,
    ai_create_sale: true,
  });
  const retailHolidays = useMemo(
    () => buildRetailHolidaysMap(viewedYear),
    [viewedYear],
  );

  const toggleTypeFilter = (type: DiscountType) => {
    setEnabledTypes((prev) => ({ ...prev, [type]: !prev[type] }));
  };

  const allTypesEnabled = (Object.keys(enabledTypes) as DiscountType[]).every(
    (k) => enabledTypes[k],
  );

  const resetTypeFilters = () => {
    setEnabledTypes({
      simple: true,
      buy_x_for_y_discount: true,
      bulk_discount: true,
      total_spend: true,
      free_products: true,
      free_shipping: true,
      bundle: true,
      ai_create_sale: true,
    });
  };

  const [typeModalOpen, setTypeModalOpen] = useState(false);
  const [selectedDateIso, setSelectedDateIso] = useState<string>(
    new Date().toISOString(),
  );
  const [activeEditorType, setActiveEditorType] = useState<DiscountType | null>(
    null,
  );
  const [editingCampaign, setEditingCampaign] = useState<CampaignDTO | null>(
    null,
  );
  const [analyticsCampaign, setAnalyticsCampaign] =
    useState<CampaignDTO | null>(null);
  const [sidekickPrefill, setSidekickPrefill] =
    useState<SidekickPrefill | null>(null);
  const handledSidekickKeyRef = useRef<string | null>(null);

  // Right-click context menu & clipboard for Copy/Paste like WooCommerce v2.22
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [copiedCampaignId, setCopiedCampaignId] = useState<string | null>(null);

  const [bannerError, setBannerError] = useState<string | null>(null);
  const [dismissedConflictBanner, setDismissedConflictBanner] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [creatingAuto, setCreatingAuto] = useState(false);

  const conflictMap = useMemo(() => buildConflictMap(campaigns), [campaigns]);
  const highConflictSummary = useMemo(() => {
    const seenPairs = new Set<string>();
    const items: Array<{ campaign: CampaignDTO; conflict: CampaignConflict }> = [];
    for (const c of campaigns) {
      const list = conflictMap[c.id];
      if (!list) continue;
      for (const cf of list) {
        if (cf.severity !== "high") continue;
        const pairKey = [c.id, cf.otherId].sort().join("::");
        if (seenPairs.has(pairKey)) continue;
        seenPairs.add(pairKey);
        items.push({ campaign: c, conflict: cf });
      }
    }
    return items;
  }, [campaigns, conflictMap]);

  const conflictSignature = useMemo(
    () =>
      highConflictSummary
        .map(({ campaign, conflict }) => `${campaign.id}:${conflict.otherId}`)
        .join("|"),
    [highConflictSummary],
  );

  // Preserve last displayed conflicts during the 350ms fade-out so content doesn't pop off abruptly
  const [renderedConflicts, setRenderedConflicts] = useState(highConflictSummary);
  useEffect(() => {
    if (highConflictSummary.length > 0) {
      setRenderedConflicts(highConflictSummary);
      setDismissedConflictBanner(false);
    }
  }, [conflictSignature]);

  const showConflictBanner =
    !dismissedConflictBanner && highConflictSummary.length > 0;

  const clearSidekickQueryParams = () => {
    try {
      const url = new URL(window.location.href);
      const keys = [
        "intent",
        "sidekickAction",
        "campaignId",
        "id",
        "name",
        "discountType",
        "type",
        "startsAt",
        "endsAt",
        "discountMethod",
        "discountCode",
        "discountMode",
        "discountValue",
        "minSubtotal",
        "minQuantity",
        "buyQuantity",
        "getQuantity",
        "bogoEffectType",
      ];
      let changed = false;
      for (const k of keys) {
        if (url.searchParams.has(k)) {
          url.searchParams.delete(k);
          changed = true;
        }
      }
      if (changed) {
        window.history.replaceState({}, "", url.pathname + url.search);
      }
    } catch {
      // ignore history errors in sandboxed iframes
    }
  };

  useEffect(() => {
    setMounted(true);
    const closeMenu = () => {
      setContextMenu(null);
      setMonthPicker(null);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setContextMenu(null);
        setMonthPicker(null);
      }
    };
    window.addEventListener("click", closeMenu);
    window.addEventListener("keydown", onKeyDown);

    const toNum = (v: unknown): number | undefined => {
      if (v === null || v === undefined || v === "") return undefined;
      const n = Number(v);
      return Number.isFinite(n) ? n : undefined;
    };

    const toStr = (v: unknown): string | undefined => {
      if (v === null || v === undefined) return undefined;
      const s = String(v).trim();
      return s.length > 0 ? s : undefined;
    };

    const normalizeDiscountType = (v: unknown): DiscountType | undefined => {
      const s = toStr(v);
      if (s && s in DISCOUNT_TYPE_META) return s as DiscountType;
      return undefined;
    };

    const applySidekickPayload = (
      sourceKey: string,
      rawAction: string | undefined,
      rawFields: Record<string, unknown>,
    ) => {
      if (handledSidekickKeyRef.current === sourceKey) return;

      const campaignId = toStr(
        rawFields.campaignId ?? rawFields.id ?? rawFields.value,
      );
      const name = toStr(rawFields.name);
      const discountType = normalizeDiscountType(
        rawFields.discountType ?? rawFields.type,
      );
      const startsAt = toStr(rawFields.startsAt);
      const endsAt = toStr(rawFields.endsAt);
      const rawMethod = toStr(rawFields.discountMethod);
      const discountMethod: DiscountMethod | undefined =
        rawMethod === "code"
          ? "code"
          : rawMethod === "automatic"
            ? "automatic"
            : undefined;
      const discountCode = toStr(rawFields.discountCode);
      const rawMode = toStr(rawFields.discountMode);
      const discountMode: "percentage" | "fixed" | undefined =
        rawMode === "fixed" || rawMode === "fixed_off"
          ? "fixed"
          : rawMode === "percentage"
            ? "percentage"
            : undefined;
      const discountValue = toNum(rawFields.discountValue);
      const minSubtotal = toNum(rawFields.minSubtotal);
      const minQuantity = toNum(rawFields.minQuantity);
      const buyQuantity = toNum(rawFields.buyQuantity);
      const getQuantity = toNum(rawFields.getQuantity);
      const rawEffect = toStr(rawFields.bogoEffectType);
      const bogoEffectType: "free" | "percentage" | "amount" | undefined =
        rawEffect === "free" || rawEffect === "percentage" || rawEffect === "amount"
          ? rawEffect
          : undefined;

      const hasAnyField = Boolean(
        rawAction ||
          campaignId ||
          name ||
          discountType ||
          startsAt ||
          endsAt ||
          discountValue !== undefined,
      );
      if (!hasAnyField) return;

      const isEdit = rawAction === "edit" || Boolean(campaignId);
      const prefill: SidekickPrefill = {
        action: isEdit ? "edit" : "create",
        campaignId,
        name,
        discountType,
        startsAt,
        endsAt,
        discountMethod,
        discountCode,
        discountMode,
        discountValue,
        minSubtotal,
        minQuantity,
        buyQuantity,
        getQuantity,
        bogoEffectType,
      };

      if (isEdit) {
        const match = campaigns.find(
          (c) =>
            (campaignId &&
              (c.id === campaignId ||
                c.saleCode === campaignId ||
                c.shopifyDiscountId === campaignId)) ||
            (!campaignId &&
              name &&
              c.name.toLowerCase() === name.toLowerCase()),
        );
        if (match) {
          handledSidekickKeyRef.current = sourceKey;
          setSidekickPrefill(prefill);
          setEditingCampaign(match);
          setActiveEditorType(match.discountType);
          return;
        }
        // If campaigns haven't loaded yet, wait for next effect pass
        if (campaigns.length === 0) return;
      }

      // Create flow (or fallback if no existing campaign matched)
      handledSidekickKeyRef.current = sourceKey;
      setSidekickPrefill({ ...prefill, action: "create" });
      setEditingCampaign(null);
      setSelectedDateIso(
        startsAt && !Number.isNaN(new Date(startsAt).getTime())
          ? new Date(startsAt).toISOString()
          : new Date().toISOString(),
      );
      if (discountType) {
        setActiveEditorType(discountType);
      } else {
        setTypeModalOpen(true);
      }
    };

    // 1. Check URL query params (both direct mapTo="query_param" fields and encoded ?intent= JSON)
    const params = new URLSearchParams(window.location.search);
    const mergedFields: Record<string, unknown> = {};
    let parsedAction = params.get("sidekickAction") ?? undefined;

    const encodedIntent = params.get("intent");
    if (encodedIntent) {
      try {
        const parsed = JSON.parse(encodedIntent) as {
          action?: string;
          value?: unknown;
          data?: Record<string, unknown>;
        };
        if (parsed.action) parsedAction = parsed.action;
        if (parsed.value !== undefined) mergedFields.value = parsed.value;
        if (parsed.data && typeof parsed.data === "object") {
          Object.assign(mergedFields, parsed.data);
        }
      } catch {
        // ignore non-JSON intent query param
      }
    }

    for (const key of [
      "campaignId",
      "id",
      "name",
      "discountType",
      "type",
      "startsAt",
      "endsAt",
      "discountMethod",
      "discountCode",
      "discountMode",
      "discountValue",
      "minSubtotal",
      "minQuantity",
      "buyQuantity",
      "getQuantity",
      "bogoEffectType",
    ]) {
      const val = params.get(key);
      if (val !== null) mergedFields[key] = val;
    }

    if (parsedAction || Object.keys(mergedFields).length > 0) {
      applySidekickPayload(
        `url:${window.location.search}`,
        parsedAction,
        mergedFields,
      );
    }

    // 2. Listen for live Shopify App Bridge Sidekick intents
    const bridgeIntents = (
      shopify as unknown as {
        intents?: {
          request?: {
            value?: {
              action?: string;
              type?: string;
              value?: unknown;
              data?: Record<string, unknown>;
            };
            subscribe?: (
              cb: (req: {
                action?: string;
                type?: string;
                value?: unknown;
                data?: Record<string, unknown>;
              }) => void,
            ) => () => void;
          };
        };
      }
    )?.intents;

    const handleBridgeIntent = (req?: {
      action?: string;
      type?: string;
      value?: unknown;
      data?: Record<string, unknown>;
    }) => {
      if (!req) return;
      const fields: Record<string, unknown> = {
        ...(req.data ?? {}),
        ...(req.value !== undefined ? { value: req.value } : {}),
      };
      applySidekickPayload(
        `bridge:${req.action || ""}:${JSON.stringify(fields)}`,
        req.action,
        fields,
      );
    };

    if (bridgeIntents?.request?.value) {
      handleBridgeIntent(bridgeIntents.request.value);
    }
    const unsubIntents = bridgeIntents?.request?.subscribe?.(handleBridgeIntent);

    return () => {
      window.removeEventListener("click", closeMenu);
      window.removeEventListener("keydown", onKeyDown);
      unsubIntents?.();
    };
  }, [campaigns, shopify]);

  const events = useMemo(() => {
    return campaigns
      .filter((c) => enabledTypes[c.discountType] !== false)
      .map((c) => {
      const meta = DISCOUNT_TYPE_META[c.discountType] ?? DISCOUNT_TYPE_META.simple;
      const startDate = new Date(c.startsAt);
      const endDate = new Date(c.endsAt);
      // FullCalendar allDay events are resizable in Month view and use an exclusive end date.
      const exclusiveEnd = addDays(
        new Date(endDate.getFullYear(), endDate.getMonth(), endDate.getDate()),
        1,
      );
      return {
        id: c.id,
        title: `${c.status === "paused" ? "⏸ " : ""}${c.name}`,
        start: toLocalDateStr(startDate),
        end: toLocalDateStr(exclusiveEnd),
        allDay: true,
        backgroundColor: c.status === "paused" ? "#6b7280" : meta.color,
        borderColor: c.status === "paused" ? "#6b7280" : meta.color,
        extendedProps: {
          campaign: c,
          thumbnails: getCampaignThumbnails(c),
        },
      };
    });
  }, [campaigns, enabledTypes]);

  const renderEventContent = (arg: EventContentArg) => {
    const thumbs =
      (arg.event.extendedProps?.thumbnails as string[] | undefined) ?? [];
    const campaign = arg.event.extendedProps?.campaign as CampaignDTO | undefined;
    const cfg = (campaign?.config ?? {}) as Record<string, unknown>;
    const isCodeMethod = cfg.discountMethod === "code";
    const codeLabel =
      isCodeMethod &&
      typeof cfg.discountCode === "string" &&
      cfg.discountCode.trim()
        ? cfg.discountCode.trim()
        : null;
    const conflicts = campaign ? conflictMap[campaign.id] ?? [] : [];
    const hasHighConflict = conflicts.some((cf) => cf.severity === "high");
    const tooltipText =
      conflicts.length > 0
        ? `${arg.event.title}\n⚠️ ${conflicts.map((cf) => cf.reason).join(" | ")}`
        : arg.event.title;
    const maxVisible = 5;
    const visible = thumbs.slice(0, maxVisible);
    const overflow = thumbs.length - visible.length;

    return (
      <div className="wss-event-content" title={tooltipText}>
        {visible.length > 0 && (
          <div className="wss-event-thumbs">
            {visible.map((url, idx) => (
              <img key={`${url}-${idx}`} src={url} alt="" loading="lazy" />
            ))}
            {overflow > 0 && (
              <span className="wss-event-thumb-more">+{overflow}</span>
            )}
          </div>
        )}
        <span className="wss-event-title">{arg.event.title}</span>
        {isCodeMethod ? (
          <span
            className="wss-event-code-pill"
            title={codeLabel ? `Discount Code: ${codeLabel}` : "Discount Code"}
          >
            {codeLabel ? `Code: ${codeLabel}` : "Code"}
          </span>
        ) : (
          <span className="wss-event-auto-pill" title="Automatic Discount">
            Auto
          </span>
        )}
        {hasHighConflict && (
          <span
            className="wss-event-conflict-pill"
            title={conflicts[0]?.reason}
          >
            ⚠ Overlap
          </span>
        )}
      </div>
    );
  };

  const defaultEndIso = useMemo(() => {
    const start = new Date(selectedDateIso);
    return new Date(start.getTime() + 7 * 24 * 3600_000).toISOString();
  }, [selectedDateIso]);

  const handleDateClick = (info: DateClickArg) => {
    const start = new Date(info.date);
    start.setHours(0, 0, 0, 0);
    setSelectedDateIso(start.toISOString());
    setEditingCampaign(null);
    setTypeModalOpen(true);
  };

  const handleSelectDiscountType = async (type: DiscountType) => {
    setTypeModalOpen(false);
    if (type === "ai_create_sale") {
      setCreatingAuto(true);
      setBannerError(null);
      try {
        const res = await fetch("/api/campaigns", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            intent: "auto_create",
            startsAt: selectedDateIso,
            durationDays: 7,
          }),
        });
        const data = (await res.json()) as { ok: boolean; error?: string };
        if (!data.ok) {
          setBannerError(data.error || "Could not auto-create sale.");
        } else {
          shopify.toast.show("Auto Sale created and scheduled!");
          onRefresh();
        }
      } catch (err) {
        setBannerError(err instanceof Error ? err.message : "Auto-sale error");
      } finally {
        setCreatingAuto(false);
      }
      return;
    }

    setEditingCampaign(null);
    setActiveEditorType(type);
  };

  const handleEventDropOrResize = async (
    arg: EventDropArg | EventResizeDoneArg,
  ) => {
    const campaign = arg.event.extendedProps?.campaign as
      | CampaignDTO
      | undefined;
    if (!arg.event.start) {
      arg.revert();
      return;
    }

    const origStart = campaign ? new Date(campaign.startsAt) : null;
    const origEnd = campaign ? new Date(campaign.endsAt) : null;

    // Combine new calendar day with original campaign time-of-day
    const newStart = new Date(
      arg.event.start.getFullYear(),
      arg.event.start.getMonth(),
      arg.event.start.getDate(),
      origStart ? origStart.getHours() : 0,
      origStart ? origStart.getMinutes() : 0,
      0,
    );

    // FullCalendar allDay end is exclusive, so subtract 1 day to get inclusive end day
    const rawEnd = arg.event.end
      ? addDays(arg.event.end, -1)
      : new Date(arg.event.start.getTime());
    const newEnd = new Date(
      rawEnd.getFullYear(),
      rawEnd.getMonth(),
      rawEnd.getDate(),
      origEnd ? origEnd.getHours() : 23,
      origEnd ? origEnd.getMinutes() : 59,
      59,
    );

    // Ensure end is strictly after start even for a single-day sale
    if (newEnd <= newStart) {
      newEnd.setHours(23, 59, 59, 0);
    }

    const start = newStart.toISOString();
    const end = newEnd.toISOString();

    setBannerError(null);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          intent: "update_dates",
          campaignId: arg.event.id,
          startsAt: start,
          endsAt: end,
        }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string };
      if (!data.ok) {
        arg.revert();
        setBannerError(data.error || "Could not move campaign.");
      } else {
        shopify.toast.show("Campaign dates updated!");
        onRefresh();
      }
    } catch (err) {
      arg.revert();
      setBannerError(err instanceof Error ? err.message : "Network error");
    }
  };

  const handleDeleteCampaign = async (campaignId: string) => {
    setBannerError(null);
    const res = await fetch("/api/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intent: "delete", campaignId }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) {
      setBannerError(data.error || "Delete failed.");
    } else {
      shopify.toast.show("Campaign deleted and prices restored.");
      onRefresh();
    }
  };

  const handleDuplicate = async (campaignId: string, targetStartIso?: string) => {
    setBannerError(null);
    const res = await fetch("/api/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        intent: "duplicate",
        campaignId,
        targetStartIso,
      }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) {
      setBannerError(data.error || "Duplicate failed.");
    } else {
      shopify.toast.show("Campaign duplicated!");
      onRefresh();
    }
  };

  const handleTogglePause = async (campaignId: string) => {
    setBannerError(null);
    const res = await fetch("/api/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ intent: "toggle_pause", campaignId }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string };
    if (!data.ok) {
      setBannerError(data.error || "Could not update status.");
    } else {
      shopify.toast.show("Campaign status updated.");
      onRefresh();
    }
  };

  const handleSyncNow = async () => {
    setSyncing(true);
    setBannerError(null);
    try {
      const res = await fetch("/api/campaigns", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ intent: "sync_now" }),
      });
      const data = (await res.json()) as {
        ok: boolean;
        summary?: {
          activatedCampaigns: number;
          restoredCampaigns: number;
          variantsUpdated: number;
          variantsRestored: number;
          errors: string[];
        };
      };
      if (data.ok && data.summary) {
        shopify.toast.show(
          `Synced! Activated ${data.summary.activatedCampaigns}, Restored ${data.summary.restoredCampaigns}.`,
        );
        if (data.summary.errors.length > 0) {
          setBannerError(data.summary.errors.join(" | "));
        }
        onRefresh();
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleEventDidMount = (info: EventMountArg) => {
    const campaign = info.event.extendedProps.campaign as CampaignDTO | undefined;
    if (!campaign) return;
    info.el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      setContextMenu({
        x: e.clientX,
        y: e.clientY,
        campaign,
      });
    });
  };

  const isSimpleEditor =
    activeEditorType === "simple" || activeEditorType === "ai_create_sale";

  return (
    <BlockStack gap="400">
      {bannerError && (
        <Banner tone="critical" onDismiss={() => setBannerError(null)}>
          <p>{bannerError}</p>
        </Banner>
      )}

      <div className="wss-calendar-card">
        <div style={{ marginBottom: 12 }}>
          <InlineStack align="end" blockAlign="center" wrap>
            <InlineStack gap="200">
              <Button
                pressed={showHolidays}
                onClick={() => setShowHolidays((prev) => !prev)}
              >
                {showHolidays ? "Holidays: On" : "Holidays: Off"}
              </Button>
              <Button onClick={handleSyncNow} loading={syncing}>
                Sync Prices &amp; Discounts Now
              </Button>
              <Button
                variant="primary"
                loading={creatingAuto}
                onClick={() => {
                  setSelectedDateIso(new Date().toISOString());
                  setEditingCampaign(null);
                  setTypeModalOpen(true);
                }}
              >
                + New Sale
              </Button>
            </InlineStack>
          </InlineStack>
        </div>

        {!mounted ? (
          <div style={{ padding: "48px 0", textAlign: "center" }}>
            <Text as="p" tone="subdued">
              Loading interactive sale calendar…
            </Text>
          </div>
        ) : (
          <div
            onClick={(e) => {
              const fcBtn = (e.target as HTMLElement).closest(
                ".fc-button",
              ) as HTMLElement | null;
              if (fcBtn) {
                fcBtn.blur();
              }
              const titleEl = (e.target as HTMLElement).closest(
                ".fc-toolbar-title",
              ) as HTMLElement | null;
              if (titleEl) {
                e.stopPropagation();
                const rect = titleEl.getBoundingClientRect();
                setMonthPicker((prev) =>
                  prev
                    ? null
                    : {
                        x: rect.left + rect.width / 2,
                        y: rect.bottom + 6,
                        year: viewedYear,
                      },
                );
              }
            }}
            onContextMenu={(e) => {
              // Right-click on a calendar day cell for Paste / Create
              const dayCell = (e.target as HTMLElement).closest(
                "[data-date]",
              ) as HTMLElement | null;
              if (dayCell && !(e.target as HTMLElement).closest(".fc-event")) {
                e.preventDefault();
                const dateStr = dayCell.getAttribute("data-date");
                if (dateStr) {
                  setContextMenu({
                    x: e.clientX,
                    y: e.clientY,
                    dateIso: new Date(`${dateStr}T00:00:00`).toISOString(),
                  });
                }
              }
            }}
          >
            <FullCalendar
              ref={calendarRef}
              plugins={[
                dayGridPlugin,
                timeGridPlugin,
                interactionPlugin,
                listPlugin,
              ]}
              initialView="dayGridMonth"
              headerToolbar={{
                left: "prev,next today",
                center: "title",
                right: "dayGridMonth,dayGridWeek,listMonth",
              }}
              datesSet={(info: DatesSetArg) => {
                const current = info.view.currentStart;
                setViewedMonth(current.getMonth());
                setViewedYear(current.getFullYear());
              }}
              height="auto"
              editable
              eventStartEditable
              eventDurationEditable
              eventResizableFromStart
              selectable
              dayMaxEvents={4}
              events={events}
              eventContent={renderEventContent}
              dayCellContent={(arg: DayCellContentArg) => {
                const dateStr = toLocalDateStr(arg.date);
                const holiday = showHolidays ? retailHolidays[dateStr] : undefined;
                return (
                  <div className="wss-day-cell-header" title={holiday}>
                    {holiday ? (
                      <span className="wss-holiday-cell-tag" title={holiday}>
                        {holiday}
                      </span>
                    ) : (
                      <span />
                    )}
                    <span>{arg.dayNumberText}</span>
                  </div>
                );
              }}
              dateClick={handleDateClick}
              eventClick={(info) => {
                const campaign = info.event.extendedProps.campaign as
                  | CampaignDTO
                  | undefined;
                if (campaign) {
                  setEditingCampaign(campaign);
                  setActiveEditorType(campaign.discountType);
                }
              }}
              eventDrop={handleEventDropOrResize}
              eventResize={handleEventDropOrResize}
              eventDidMount={handleEventDidMount}
            />
          </div>
        )}

        {/* Bottom Interactive Filter Bar */}
        <div className="wss-filters-bar">
          {(Object.keys(DISCOUNT_TYPE_META) as DiscountType[])
            .filter(
              (type) =>
                type !== "bundle" ||
                campaigns.some((c) => c.discountType === "bundle"),
            )
            .map((type) => {
            const meta = DISCOUNT_TYPE_META[type];
            const active = enabledTypes[type];
            return (
              <button
                key={type}
                type="button"
                className={`wss-filter-pill ${active ? "active" : "inactive"}`}
                onClick={() => toggleTypeFilter(type)}
                aria-pressed={active}
                title={
                  active
                    ? `Hide ${meta.shortLabel} campaigns`
                    : `Show ${meta.shortLabel} campaigns`
                }
              >
                <span
                  className="wss-filter-check"
                  style={{
                    backgroundColor: active ? meta.color : "transparent",
                    borderColor: meta.color,
                  }}
                >
                  {active ? "✓" : ""}
                </span>
                <span>{meta.shortLabel}</span>
              </button>
            );
          })}
          {!allTypesEnabled && (
            <button
              type="button"
              className="wss-filter-reset"
              onClick={resetTypeFilters}
            >
              Show All
            </button>
          )}
        </div>
      </div>

      <div
        className={`wss-overlap-banner-wrap${showConflictBanner ? " wss-visible" : ""}`}
        aria-hidden={!showConflictBanner}
      >
        <div className="wss-overlap-banner-inner">
          {renderedConflicts.length > 0 && (
            <Banner
              tone="warning"
              title={`${renderedConflicts.length} overlapping double-discount ${renderedConflicts.length === 1 ? "risk" : "risks"} detected`}
              onDismiss={() => setDismissedConflictBanner(true)}
            >
              <BlockStack gap="100">
                {renderedConflicts.slice(0, 3).map(({ campaign, conflict }) => (
                  <Text
                    key={`${campaign.id}-${conflict.otherId}`}
                    as="p"
                    variant="bodySm"
                  >
                    <strong>{campaign.name}:</strong> {conflict.reason}
                  </Text>
                ))}
                <Text as="p" variant="bodySm" tone="subdued">
                  Drag any bar on the calendar to separate dates, click a sale
                  to adjust combination settings, or ask Shopify Sidekick to
                  move one automatically.
                </Text>
              </BlockStack>
            </Banner>
          )}
        </div>
      </div>

      {/* Clickable Month/Year Popover */}
      {monthPicker && (
        <div
          className="wss-month-popover"
          style={{ top: monthPicker.y, left: monthPicker.x }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="wss-month-popover-header">
            <button
              type="button"
              className="wss-month-popover-nav"
              aria-label="Previous year"
              onClick={() =>
                setMonthPicker((prev) =>
                  prev ? { ...prev, year: prev.year - 1 } : null,
                )
              }
            >
              ‹
            </button>
            <span className="wss-month-popover-year">{monthPicker.year}</span>
            <button
              type="button"
              className="wss-month-popover-nav"
              aria-label="Next year"
              onClick={() =>
                setMonthPicker((prev) =>
                  prev ? { ...prev, year: prev.year + 1 } : null,
                )
              }
            >
              ›
            </button>
          </div>

          <div className="wss-month-popover-grid">
            {shortMonthNames.map((label, idx) => {
              const isSelected =
                monthPicker.year === viewedYear && idx === viewedMonth;
              const isCurrentRealMonth =
                monthPicker.year === nowDate.getFullYear() &&
                idx === nowDate.getMonth();
              return (
                <button
                  key={label}
                  type="button"
                  className={`wss-month-popover-btn${isSelected ? " wss-month-active" : ""}${isCurrentRealMonth && !isSelected ? " wss-month-today" : ""}`}
                  onClick={() => handleJumpToMonthYear(monthPicker.year, idx)}
                >
                  {label}
                </button>
              );
            })}
          </div>

          <div className="wss-month-popover-footer">
            <button
              type="button"
              className="wss-month-popover-today-btn"
              onClick={() =>
                handleJumpToMonthYear(
                  nowDate.getFullYear(),
                  nowDate.getMonth(),
                )
              }
            >
              Jump to Today
            </button>
          </div>
        </div>
      )}

      {/* Right-Click Context Menu */}
      {contextMenu && (
        <div
          className="wss-context-menu"
          style={{ top: contextMenu.y, left: contextMenu.x }}
          onClick={(e) => e.stopPropagation()}
        >
          {contextMenu.campaign ? (
            <>
              <div className="wss-context-menu-header">
                {contextMenu.campaign.name} ({contextMenu.campaign.saleCode})
              </div>
              <button
                type="button"
                onClick={() => {
                  setEditingCampaign(contextMenu.campaign!);
                  setActiveEditorType(contextMenu.campaign!.discountType);
                  setContextMenu(null);
                }}
              >
                Edit Campaign
              </button>
              <button
                type="button"
                onClick={() => {
                  setAnalyticsCampaign(contextMenu.campaign!);
                  setContextMenu(null);
                }}
              >
                View Analytics
              </button>
              <button
                type="button"
                onClick={async () => {
                  const target = contextMenu.campaign!;
                  setContextMenu(null);
                  try {
                    const slug = target.name
                      .toLowerCase()
                      .replace(/[^a-z0-9]+/g, "-")
                      .replace(/^-|-$/g, "");
                    await downloadAuthenticatedCsv(
                      `/api/campaigns?format=csv&campaignId=${encodeURIComponent(target.id)}`,
                      `${slug || target.saleCode}-export.csv`,
                    );
                    shopify.toast.show(`Exported "${target.name}" CSV!`);
                  } catch (err) {
                    shopify.toast.show(
                      err instanceof Error ? err.message : "CSV export failed",
                      { isError: true },
                    );
                  }
                }}
              >
                Export Sale (CSV)
              </button>
              <button
                type="button"
                onClick={() => {
                  navigator.clipboard?.writeText(contextMenu.campaign!.saleCode);
                  shopify.toast.show(
                    `Copied ID: ${contextMenu.campaign!.saleCode}`,
                  );
                  setContextMenu(null);
                }}
              >
                Copy Sale ID ({contextMenu.campaign.saleCode})
              </button>
              <button
                type="button"
                onClick={() => {
                  setCopiedCampaignId(contextMenu.campaign!.id);
                  shopify.toast.show("Copied! Right-click any day to paste.");
                  setContextMenu(null);
                }}
              >
                Copy to Clipboard (for Paste)
              </button>
              <button
                type="button"
                onClick={() => {
                  handleDuplicate(contextMenu.campaign!.id);
                  setContextMenu(null);
                }}
              >
                Duplicate Campaign
              </button>
              <button
                type="button"
                onClick={() => {
                  handleTogglePause(contextMenu.campaign!.id);
                  setContextMenu(null);
                }}
              >
                {contextMenu.campaign.status === "paused"
                  ? "Resume Campaign"
                  : "Pause Campaign"}
              </button>
              <button
                type="button"
                className="wss-danger"
                onClick={() => {
                  handleDeleteCampaign(contextMenu.campaign!.id);
                  setContextMenu(null);
                }}
              >
                Delete Campaign
              </button>
            </>
          ) : (
            <>
              <div className="wss-context-menu-header">
                {contextMenu.dateIso?.slice(0, 10)}
              </div>
              <button
                type="button"
                onClick={() => {
                  if (contextMenu.dateIso) {
                    setSelectedDateIso(contextMenu.dateIso);
                  }
                  setEditingCampaign(null);
                  setTypeModalOpen(true);
                  setContextMenu(null);
                }}
              >
                + Create Sale on This Date
              </button>
              {copiedCampaignId && (
                <button
                  type="button"
                  onClick={() => {
                    handleDuplicate(copiedCampaignId, contextMenu.dateIso);
                    setContextMenu(null);
                  }}
                >
                  Paste Copied Campaign Here
                </button>
              )}
            </>
          )}
        </div>
      )}

      {/* Per-Campaign Right-Click Analytics Modal */}
      <CampaignAnalyticsModal
        campaign={analyticsCampaign}
        onClose={() => setAnalyticsCampaign(null)}
        onEditCampaign={(c) => {
          setEditingCampaign(c);
          setActiveEditorType(c.discountType);
        }}
      />

      {/* Step 1: Choose Discount Type Modal */}
      <SaleTypeModal
        open={typeModalOpen}
        initialDateLabel={selectedDateIso.slice(0, 10)}
        onClose={() => setTypeModalOpen(false)}
        onSelect={handleSelectDiscountType}
      />

      {/* Step 2a: Simple / Auto Sale Modal */}
      <SimpleSaleModal
        open={Boolean(activeEditorType && isSimpleEditor)}
        editingCampaign={editingCampaign}
        allCampaigns={campaigns}
        sidekickPrefill={sidekickPrefill}
        defaultStartIso={selectedDateIso}
        defaultEndIso={defaultEndIso}
        currencyCode={currencyCode}
        onClose={() => {
          setActiveEditorType(null);
          setEditingCampaign(null);
          setSidekickPrefill(null);
          clearSidekickQueryParams();
        }}
        onSaved={(savedId?: string) => {
          if (sidekickPrefill && savedId) {
            const bridgeIntents = (
              shopify as unknown as {
                intents?: {
                  response?: { ok?: (data?: Record<string, unknown>) => void };
                };
              }
            )?.intents;
            bridgeIntents?.response?.ok?.({ id: savedId });
          }
          setSidekickPrefill(null);
          clearSidekickQueryParams();
          onRefresh();
        }}
        onDelete={handleDeleteCampaign}
      />

      {/* Step 2b: Dynamic Shopify Function Discount Modal */}
      {activeEditorType && !isSimpleEditor && (
        <DynamicSaleModal
          open
          discountType={activeEditorType}
          editingCampaign={editingCampaign}
          allCampaigns={campaigns}
          sidekickPrefill={sidekickPrefill}
          defaultStartIso={selectedDateIso}
          defaultEndIso={defaultEndIso}
          currencyCode={currencyCode}
          onClose={() => {
            setActiveEditorType(null);
            setEditingCampaign(null);
            setSidekickPrefill(null);
            clearSidekickQueryParams();
          }}
          onSaved={(savedId?: string) => {
            if (sidekickPrefill && savedId) {
              const bridgeIntents = (
                shopify as unknown as {
                  intents?: {
                    response?: { ok?: (data?: Record<string, unknown>) => void };
                  };
                }
              )?.intents;
              bridgeIntents?.response?.ok?.({ id: savedId });
            }
            setSidekickPrefill(null);
            clearSidekickQueryParams();
            onRefresh();
          }}
          onDelete={handleDeleteCampaign}
        />
      )}
    </BlockStack>
  );
}
