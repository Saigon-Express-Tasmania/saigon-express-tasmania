/**
 * Where an order came from: the first `utm_source`, `utm_medium` and
 * `utm_campaign` of the customer's visit, and whether they arrived through a
 * Facebook link (`fbclid`). The click id itself is never sent or stored.
 *
 * The website (`src/lib/order-attribution.ts`) sends them as `attribution`
 * with new catering and wholesale orders, and only when the visitor accepted
 * analytics cookies. They are marketing labels, not customer details: they
 * never go to Stripe, into an email or onto a page the customer sees, and are
 * never logged next to a customer's name, email or phone.
 *
 * A value that is too long or has other characters is dropped, never
 * rejected: a strange tag must not stop anyone from ordering.
 *
 * Keep the rules in step with `src/lib/order-attribution.ts` and the check
 * constraints in `supabase/migrations/20261209200000_order_attribution.sql`.
 */

export const ORDER_ATTRIBUTION_MAX_LENGTH = 100;

/** Letters, digits, spaces and `. _ ~ + -`. */
const ATTRIBUTION_VALUE_PATTERN = /^[A-Za-z0-9 ._~+-]+$/;

/** The `orders` / `draft_orders` / `archived_orders` columns. */
export type OrderAttribution = {
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  /** null when nothing was recorded for the order. */
  fbclid_present: boolean | null;
};

export const NO_ORDER_ATTRIBUTION: OrderAttribution = {
  utm_source: null,
  utm_medium: null,
  utm_campaign: null,
  fbclid_present: null,
};

export function cleanAttributionValue(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > ORDER_ATTRIBUTION_MAX_LENGTH) return null;
  return ATTRIBUTION_VALUE_PATTERN.test(trimmed) ? trimmed : null;
}

/** The request body's `attribution`; anything unusable becomes null. */
export function parseOrderAttribution(value: unknown): OrderAttribution {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return NO_ORDER_ATTRIBUTION;
  }

  const data = value as Record<string, unknown>;
  const attribution: OrderAttribution = {
    utm_source: cleanAttributionValue(data.utmSource),
    utm_medium: cleanAttributionValue(data.utmMedium),
    utm_campaign: cleanAttributionValue(data.utmCampaign),
    fbclid_present: data.fbclidPresent === true,
  };

  return hasOrderAttribution(attribution) ? attribution : NO_ORDER_ATTRIBUTION;
}

export function hasOrderAttribution(attribution: OrderAttribution): boolean {
  return Boolean(
    attribution.utm_source ||
      attribution.utm_medium ||
      attribution.utm_campaign ||
      attribution.fbclid_present,
  );
}
