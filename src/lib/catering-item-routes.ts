import type { CateringPack } from "@/lib/supabase/catering-packs";

export const CATERING_CATEGORIES_ANCHOR = "catering-categories";

export function parseNumericCateringItemId(raw: string): number | null {
  const id = Number.parseInt(raw, 10);
  if (!Number.isFinite(id) || id < 1 || String(id) !== raw.trim()) {
    return null;
  }
  return id;
}

/**
 * Locale-less path of a catering item page. Pass it to the locale-aware
 * `Link` / router from `@/i18n/navigation`, which add the `/vi` prefix.
 */
export function cateringItemDetailPath(item: Pick<CateringPack, "id">): string {
  return `/catering/${item.id}`;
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
