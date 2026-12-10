/**
 * Google review links for the customer thank-you email, stored as JSON in the
 * `settings` row `google_review_links`:
 *
 *   { "default": "https://g.page/r/.../review", "stores": { "30001": "https://..." } }
 *
 * The order-thank-you-email Edge Function reads it with
 * supabase/functions/_shared/google-review-links.ts: keep the two in step.
 */

export const GOOGLE_REVIEW_LINKS_KEY = 'google_review_links';

export type GoogleReviewLinks = {
  /** Used when the order's restaurant has no link of its own, or the order has none. */
  default: string;
  /** Keyed by store_locations.id (as a string). */
  stores: Record<string, string>;
};

export const EMPTY_GOOGLE_REVIEW_LINKS: GoogleReviewLinks = { default: '', stores: {} };

/** An absolute https link (blank is allowed and means "no link"). */
export function isValidReviewUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  try {
    const url = new URL(trimmed);
    return url.protocol === 'https:' && Boolean(url.hostname);
  } catch {
    return false;
  }
}

export function parseGoogleReviewLinks(raw: string | null | undefined): GoogleReviewLinks {
  if (!raw?.trim()) return { ...EMPTY_GOOGLE_REVIEW_LINKS, stores: {} };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { ...EMPTY_GOOGLE_REVIEW_LINKS, stores: {} };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { ...EMPTY_GOOGLE_REVIEW_LINKS, stores: {} };
  }

  const record = parsed as Record<string, unknown>;
  const stores: Record<string, string> = {};
  if (record.stores && typeof record.stores === 'object' && !Array.isArray(record.stores)) {
    for (const [storeId, value] of Object.entries(record.stores as Record<string, unknown>)) {
      const key = storeId.trim();
      if (key && typeof value === 'string' && value.trim()) stores[key] = value.trim();
    }
  }

  return {
    default: typeof record.default === 'string' ? record.default.trim() : '',
    stores,
  };
}

/** How many filled-in links are not valid https links. */
export function countInvalidReviewLinks(links: GoogleReviewLinks): number {
  return [links.default, ...Object.values(links.stores)].filter(
    (value) => !isValidReviewUrl(value),
  ).length;
}

/** The setting's value, or null when no link is set (the key is then removed). */
export function serializeGoogleReviewLinks(links: GoogleReviewLinks): string | null {
  const stores: Record<string, string> = {};
  for (const [storeId, value] of Object.entries(links.stores)) {
    if (value.trim()) stores[storeId] = value.trim();
  }
  const defaultUrl = links.default.trim();
  if (!defaultUrl && Object.keys(stores).length === 0) return null;
  return JSON.stringify({ default: defaultUrl, stores });
}
