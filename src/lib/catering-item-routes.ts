import type { CateringPack } from "@/lib/supabase/catering-packs";

export const CATERING_CATEGORIES_ANCHOR = "catering-categories";

export function parseNumericCateringItemId(raw: string): number | null {
  const id = Number.parseInt(raw, 10);
  if (!Number.isFinite(id) || id < 1 || String(id) !== raw.trim()) {
    return null;
  }
  return id;
}

type CateringItemAddress = Pick<CateringPack, "id"> & { slug?: string | null };

/** `banh-mi-box` (the item's slug) or, for an item without one, its id. */
export function cateringItemDetailSegment(item: CateringItemAddress): string {
  const slug = item.slug?.trim();
  if (slug) return encodeURIComponent(slug);
  return String(item.id);
}

/**
 * Locale-less path of a catering item page. Pass it to the locale-aware
 * `Link` / router from `@/i18n/navigation`, which add the `/vi` prefix.
 * `/catering/<id>` still opens the page, with its canonical at this path.
 */
export function cateringItemDetailPath(item: CateringItemAddress): string {
  return `/catering/${cateringItemDetailSegment(item)}`;
}

/** Locale-less path of the catering list (see `cateringItemDetailPath`). */
export function cateringListPath(
  category?: string | null,
  anchor?: string,
): string {
  const base = "/catering";
  const trimmed = category?.trim();
  let path = base;
  if (trimmed) {
    path = `${base}?category=${encodeURIComponent(trimmed)}`;
  }
  if (anchor) {
    path = `${path}#${anchor}`;
  }
  return path;
}
