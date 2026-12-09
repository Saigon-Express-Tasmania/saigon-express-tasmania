import {
  getCookieConsent,
  type CookieConsentStatus,
} from "@/lib/cookie-consent";

/**
 * Where a visit came from, sent with new catering and wholesale orders so we
 * can tell which Facebook post led to an order (`utm_campaign` is the post's
 * draft name).
 *
 * - Only the first tagged landing of a visit counts (a visit = the browser
 *   tab's session, like `sessionStorage`).
 * - `fbclid`: only whether it was there, never its value.
 * - Consent: this measures our ads, which the cookie banner only allows after
 *   "Accept all". Before a choice the tags are held in memory; "Accept all"
 *   keeps them in `sessionStorage`, "Essential only" forgets them. Nothing is
 *   sent with an order without consent.
 * - Marketing labels, not customer details: never shown to the customer.
 *
 * The value rules match `supabase/functions/_shared/order-attribution.ts`,
 * which checks them again before an order is saved.
 */

export type OrderAttribution = {
  utmSource?: string;
  utmMedium?: string;
  utmCampaign?: string;
  fbclidPresent: boolean;
};

const STORAGE_KEY = "saigon-visit-attribution";
const MAX_LENGTH = 100;
/** Letters, digits, spaces and `. _ ~ + -`. */
const VALUE_PATTERN = /^[A-Za-z0-9 ._~+-]+$/;

/** Tags seen before the visitor chose in the cookie banner. */
let heldUntilConsent: OrderAttribution | null = null;

function cleanValue(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_LENGTH) return undefined;
  return VALUE_PATTERN.test(trimmed) ? trimmed : undefined;
}

function toAttribution(values: {
  utmSource?: unknown;
  utmMedium?: unknown;
  utmCampaign?: unknown;
  fbclidPresent: boolean;
}): OrderAttribution | null {
  const utmSource = cleanValue(values.utmSource);
  const utmMedium = cleanValue(values.utmMedium);
  const utmCampaign = cleanValue(values.utmCampaign);
  if (!utmSource && !utmMedium && !utmCampaign && !values.fbclidPresent) {
    return null;
  }
  return {
    ...(utmSource ? { utmSource } : {}),
    ...(utmMedium ? { utmMedium } : {}),
    ...(utmCampaign ? { utmCampaign } : {}),
    fbclidPresent: values.fbclidPresent,
  };
}

/** The tags in a landing page's query string, or null when it has none. */
export function attributionFromSearchParams(
  params: URLSearchParams,
): OrderAttribution | null {
  return toAttribution({
    utmSource: params.get("utm_source"),
    utmMedium: params.get("utm_medium"),
    utmCampaign: params.get("utm_campaign"),
    fbclidPresent: Boolean(params.get("fbclid")?.trim()),
  });
}

function consentStatus(): CookieConsentStatus | null {
  try {
    return getCookieConsent();
  } catch {
    return null;
  }
}

function readStored(): OrderAttribution | null {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const stored = JSON.parse(raw) as Record<string, unknown>;
    return toAttribution({ ...stored, fbclidPresent: stored.fbclidPresent === true });
  } catch {
    return null;
  }
}

/** Keeps the first tags of the visit: an earlier record is never replaced. */
function storeIfFirst(attribution: OrderAttribution): void {
  try {
    if (!window.sessionStorage.getItem(STORAGE_KEY)) {
      window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(attribution));
    }
  } catch {
    // Storage blocked: the copy held in memory is used instead.
  }
}

function forget(): void {
  heldUntilConsent = null;
  try {
    window.sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    // Nothing stored.
  }
}

/**
 * Call when a page of the site loads in the browser (a full page load, not a
 * client-side navigation), with `window.location.search`.
 */
export function captureVisitAttribution(search: string): void {
  if (typeof window === "undefined") return;
  const consent = consentStatus();
  if (consent === "rejected") return;

  const landing = attributionFromSearchParams(new URLSearchParams(search));
  if (!landing) return;

  heldUntilConsent ??= landing;
  if (consent === "accepted") storeIfFirst(heldUntilConsent);
}

/** The visitor chose in the cookie banner (or changed their choice). */
export function applyAttributionConsent(status: CookieConsentStatus): void {
  if (typeof window === "undefined") return;
  if (status === "rejected") {
    forget();
    return;
  }
  if (heldUntilConsent) storeIfFirst(heldUntilConsent);
}

/**
 * What to send as `attribution` with a new catering or wholesale order:
 * `undefined` without consent or when the visit carried no tags.
 */
export function getOrderAttribution(): OrderAttribution | undefined {
  if (typeof window === "undefined" || consentStatus() !== "accepted") {
    return undefined;
  }
  return readStored() ?? heldUntilConsent ?? undefined;
}
