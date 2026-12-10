import { ENV } from "@/config/env";

/**
 * Conversion events for Google Analytics 4, Google Ads and the Meta Pixel.
 *
 * The tags are loaded by `components/MarketingTags.tsx` only after the visitor
 * accepts cookies, and only for the IDs set in the environment. Events sent
 * before that are held in memory and delivered if the tags load during the
 * visit (a visitor who lands on a dish page from an ad and then accepts cookies
 * still counts); without consent they are never sent. Callers never need to
 * check consent themselves.
 *
 * Event names follow the GA4 ecommerce spec and the Meta standard events, so
 * both ad platforms can build audiences and optimise campaigns without any
 * custom mapping:
 *
 * | Site action              | GA4 / Google Ads   | Meta Pixel         |
 * | ------------------------ | ------------------ | ------------------ |
 * | open a dish / pack page  | `view_item`        | `ViewContent`      |
 * | add to a cart            | `add_to_cart`      | `AddToCart`        |
 * | open the checkout        | `begin_checkout`   | `InitiateCheckout` |
 * | order paid by card       | `purchase`         | `Purchase`         |
 * | enquiry form sent        | `generate_lead`    | `Lead` / `Contact` |
 * | catering quote requested | `generate_lead`    | `Lead`             |
 *
 * A catering order with an estimated price is sent as a quote request: no
 * money changes hands, so it counts as a lead. It becomes a purchase when the
 * customer pays the quote (member orders page, order tracking page or the
 * guest's last-order panel).
 */

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    fbq?: (...args: unknown[]) => void;
  }
}

const CURRENCY = "AUD";
const PENDING_PURCHASE_KEY = "saigon-pending-purchase";
const TRACKED_PURCHASES_KEY = "saigon-tracked-purchases";

/** Which part of the business an item or enquiry belongs to. */
export type AnalyticsChannel = "menu" | "catering" | "wholesale";
export type LeadKind = "catering" | "wholesale" | "franchise" | "contact";

export type AnalyticsItem = {
  id: string | number;
  name: string;
  category?: string | null;
  /** Unit price in AUD; strings such as "13.9" or "$95" are parsed. */
  price?: number | string | null;
  quantity?: number;
};

/** Dispatched on `window` by MarketingTags once `gtag` / `fbq` exist. */
export const MARKETING_TAGS_READY_EVENT = "saigon-marketing-tags-ready";

const MAX_QUEUED_EVENTS = 50;
const queued: Array<() => void> = [];
let waitingForTags = false;

/** Run `send` now if the tags are loaded, otherwise when (and if) they load. */
function whenTagsReady(send: () => void): void {
  if (typeof window === "undefined") return;
  if (window.gtag || window.fbq) {
    send();
    return;
  }
  if (queued.length < MAX_QUEUED_EVENTS) queued.push(send);
  if (!waitingForTags) {
    waitingForTags = true;
    window.addEventListener(
      MARKETING_TAGS_READY_EVENT,
      () => {
        for (const queuedSend of queued.splice(0)) queuedSend();
      },
      { once: true },
    );
  }
}

function gtag(...args: unknown[]): void {
  window.gtag?.(...args);
}

function fbq(...args: unknown[]): void {
  window.fbq?.(...args);
}

function toAmount(price: AnalyticsItem["price"]): number | null {
  if (price == null) return null;
  const value =
    typeof price === "number"
      ? price
      : Number.parseFloat(price.replace(/[^\d.]/g, ""));
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) / 100 : null;
}

function toGaItem(item: AnalyticsItem, channel: AnalyticsChannel) {
  const price = toAmount(item.price);
  return {
    item_id: String(item.id),
    item_name: item.name,
    item_brand: "Saigon Express",
    item_list_name: channel,
    ...(item.category ? { item_category: item.category } : {}),
    ...(price != null ? { price } : {}),
    quantity: item.quantity ?? 1,
  };
}

function totalOf(items: AnalyticsItem[]): number | null {
  let total = 0;
  for (const item of items) {
    const price = toAmount(item.price);
    if (price == null) return null;
    total += price * (item.quantity ?? 1);
  }
  return Math.round(total * 100) / 100;
}

/** `value` + `currency`, left out when the price is unknown. */
function valueParams(value: number | null) {
  return value != null && value > 0 ? { value, currency: CURRENCY } : {};
}

function metaContents(items: AnalyticsItem[]) {
  return {
    content_type: "product",
    content_ids: items.map((item) => String(item.id)),
    contents: items.map((item) => ({
      id: String(item.id),
      quantity: item.quantity ?? 1,
    })),
  };
}

export function trackViewItem(item: AnalyticsItem, channel: AnalyticsChannel): void {
  const value = totalOf([item]);
  whenTagsReady(() => {
    gtag("event", "view_item", {
      ...valueParams(value),
      items: [toGaItem(item, channel)],
    });
    fbq("track", "ViewContent", {
      ...metaContents([item]),
      content_name: item.name,
      content_category: item.category ?? channel,
      ...valueParams(value),
    });
  });
}

export function trackAddToCart(item: AnalyticsItem, channel: AnalyticsChannel): void {
  const value = totalOf([item]);
  whenTagsReady(() => {
    gtag("event", "add_to_cart", {
      ...valueParams(value),
      items: [toGaItem(item, channel)],
    });
    fbq("track", "AddToCart", {
      ...metaContents([item]),
      content_name: item.name,
      ...valueParams(value),
    });
  });
}

export function trackBeginCheckout(
  items: AnalyticsItem[],
  channel: AnalyticsChannel,
): void {
  if (items.length === 0) return;
  const value = totalOf(items);
  whenTagsReady(() => {
    gtag("event", "begin_checkout", {
      ...valueParams(value),
      items: items.map((item) => toGaItem(item, channel)),
    });
    fbq("track", "InitiateCheckout", {
      ...metaContents(items),
      num_items: items.reduce((sum, item) => sum + (item.quantity ?? 1), 0),
      ...valueParams(value),
    });
  });
}

/** A line of an order saved in the database (`order_items`). */
type SavedOrderLine = {
  menu_item_id: number;
  item_name: string;
  unit_price: number;
  qty: number;
};

/** The lines of a saved order, e.g. a catering quote being paid. */
export function savedOrderItems(lines: SavedOrderLine[]): AnalyticsItem[] {
  return lines.map((line) => ({
    id: line.menu_item_id,
    name: line.item_name,
    price: line.unit_price,
    quantity: line.qty,
  }));
}

export type PurchaseDetails = {
  /** Order id (or the payment session id) — used to count each order once. */
  transactionId: string | number;
  items: AnalyticsItem[];
  channel: AnalyticsChannel;
  /** Order total in AUD; defaults to the sum of the items. */
  value?: number | null;
};

function alreadyTracked(transactionId: string): boolean {
  try {
    const tracked: string[] = JSON.parse(
      window.localStorage.getItem(TRACKED_PURCHASES_KEY) ?? "[]",
    );
    if (tracked.includes(transactionId)) return true;
    window.localStorage.setItem(
      TRACKED_PURCHASES_KEY,
      JSON.stringify([...tracked, transactionId].slice(-20)),
    );
  } catch {
    // Storage unavailable: better to count the order than to drop it.
  }
  return false;
}

export function trackPurchase(details: PurchaseDetails): void {
  const transactionId = String(details.transactionId);
  const value = details.value ?? totalOf(details.items);

  whenTagsReady(() => {
    if (alreadyTracked(transactionId)) return;

    gtag("event", "purchase", {
      transaction_id: transactionId,
      ...valueParams(value),
      items: details.items.map((item) => toGaItem(item, details.channel)),
    });
    if (ENV.googleAdsId && ENV.googleAdsPurchaseLabel) {
      gtag("event", "conversion", {
        send_to: `${ENV.googleAdsId}/${ENV.googleAdsPurchaseLabel}`,
        transaction_id: transactionId,
        ...valueParams(value),
      });
    }
    fbq(
      "track",
      "Purchase",
      {
        ...metaContents(details.items),
        num_items: details.items.reduce(
          (sum, item) => sum + (item.quantity ?? 1),
          0,
        ),
        // Meta requires a value and currency on Purchase.
        value: value ?? 0,
        currency: CURRENCY,
      },
      { eventID: `purchase-${transactionId}` },
    );
  });
}

/**
 * Card payments leave the site for Stripe, so the cart is gone by the time the
 * customer lands on the success page. Remember what was ordered before the
 * redirect; `trackPendingPurchase` reports it on return.
 */
export function rememberPendingPurchase(
  details: Omit<PurchaseDetails, "transactionId">,
): void {
  try {
    window.sessionStorage.setItem(PENDING_PURCHASE_KEY, JSON.stringify(details));
  } catch {
    // Private mode / storage full: the purchase is simply not reported.
  }
}

export function trackPendingPurchase(transactionId: string | number | null): void {
  if (transactionId == null || typeof window === "undefined") return;
  try {
    const stored = window.sessionStorage.getItem(PENDING_PURCHASE_KEY);
    if (!stored) return;
    window.sessionStorage.removeItem(PENDING_PURCHASE_KEY);
    const details = JSON.parse(stored) as Omit<PurchaseDetails, "transactionId">;
    trackPurchase({ ...details, transactionId });
  } catch {
    // Ignore a corrupt snapshot.
  }
}

/** An enquiry form was submitted successfully. */
export function trackLead(kind: LeadKind): void {
  whenTagsReady(() => {
    gtag("event", "generate_lead", { lead_type: kind });
    if (ENV.googleAdsId && ENV.googleAdsLeadLabel) {
      gtag("event", "conversion", {
        send_to: `${ENV.googleAdsId}/${ENV.googleAdsLeadLabel}`,
        lead_type: kind,
      });
    }
    fbq("track", kind === "contact" ? "Contact" : "Lead", {
      content_category: kind,
    });
  });
}

/** Tell tags that are already loaded about a change of cookie choice. */
export function applyMarketingConsent(granted: boolean): void {
  if (typeof window === "undefined") return;
  const state = granted ? "granted" : "denied";
  gtag("consent", "update", {
    ad_storage: state,
    ad_user_data: state,
    ad_personalization: state,
    analytics_storage: state,
  });
  fbq("consent", granted ? "grant" : "revoke");
}
