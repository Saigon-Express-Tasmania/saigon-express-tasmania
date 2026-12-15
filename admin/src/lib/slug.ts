/** Longest slug made from a name; a longer one is cut at a word ("-"). */
export const MAX_SLUG_LENGTH = 80;

/** Apostrophes, soft hyphens and zero-width characters, dropped before slugging. */
const DROPPED_CHARACTERS = /['\u2019\u02BC\u00AD\u200B-\u200D\u2060\uFEFF]/g;

/**
 * URL-safe slug from a display name: "Hobart's best bánh mì" → "hobarts-best-banh-mi".
 * Accents and "đ" become plain letters, apostrophes, soft hyphens and zero-width
 * characters are dropped, and anything else between letters and digits becomes "-".
 * The catering backfill in supabase/migrations/20261211120000_seo_slugs_and_dates.sql
 * and `uniqueSlug` in supabase/functions/_shared/blog/article.ts follow the same rule.
 */
export function slugFromName(name: string): string {
  const slug = name
    .replace(DROPPED_CHARACTERS, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length <= MAX_SLUG_LENGTH) return slug;
  const cut = slug.slice(0, MAX_SLUG_LENGTH + 1);
  const lastDash = cut.lastIndexOf("-");
  return (lastDash > 0 ? cut.slice(0, lastDash) : slug.slice(0, MAX_SLUG_LENGTH)).replace(/-+$/, "");
}

/** Use stored slug when present; otherwise derive from name. */
export function resolveMenuSlug(
  slug: string | null | undefined,
  name: string,
): string {
  const trimmed = slug?.trim();
  if (trimmed) return trimmed;
  return slugFromName(name);
}

/** A slug as the database accepts it (`blog_posts_slug_format`): lowercase kebab-case. */
export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
