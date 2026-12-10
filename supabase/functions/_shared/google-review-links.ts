/**
 * Google review links for the thank-you email, stored as JSON in the public
 * `settings` row `google_review_links`:
 *
 *   { "default": "https://g.page/r/.../review", "stores": { "30001": "https://..." } }
 *
 * The admin edits it in Settings → Google review links. Keep this file in step with
 * admin/src/pages/Settings/googleReviewLinks.ts.
 */

export const GOOGLE_REVIEW_LINKS_KEY = "google_review_links";

export type GoogleReviewLinks = {
  /** Used when the order's restaurant has no link of its own, or the order has none. */
  default: string;
  /** Keyed by store_locations.id (as a string). */
  stores: Record<string, string>;
};

/** Only absolute https links are accepted; anything else is dropped. */
export function normalizeReviewUrl(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  try {
    const url = new URL(trimmed);
    return url.protocol === "https:" && url.hostname ? trimmed : "";
  } catch {
    return "";
  }
}

export function parseGoogleReviewLinks(raw: string | null | undefined): GoogleReviewLinks {
  const empty: GoogleReviewLinks = { default: "", stores: {} };
  if (!raw?.trim()) return empty;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return empty;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return empty;

  const record = parsed as Record<string, unknown>;
  const stores: Record<string, string> = {};
  const rawStores = record.stores;
  if (rawStores && typeof rawStores === "object" && !Array.isArray(rawStores)) {
    for (const [storeId, value] of Object.entries(rawStores as Record<string, unknown>)) {
      const key = storeId.trim();
      const url = normalizeReviewUrl(value);
      if (key && url) stores[key] = url;
    }
  }

  return { default: normalizeReviewUrl(record.default), stores };
}

/** The restaurant's own link, else the default link, else null. */
export function resolveGoogleReviewUrl(
  links: GoogleReviewLinks,
  storeId: number | string | null | undefined,
): string | null {
  if (storeId != null) {
    const storeUrl = links.stores[String(storeId).trim()];
    if (storeUrl) return storeUrl;
  }
  return links.default || null;
}
