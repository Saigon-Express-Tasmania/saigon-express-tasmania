import type { MenuItem } from "@/contexts/CartContext";

export const MENU_CATEGORIES_ANCHOR = "categories";

export function parseNumericMenuItemId(raw: string): number | null {
  const id = Number.parseInt(raw, 10);
  if (!Number.isFinite(id) || id < 1 || String(id) !== raw.trim()) {
    return null;
  }
  return id;
}

export function menuItemDetailSegment(
  item: Pick<MenuItem, "slug" | "id">,
): string {
  const slug = item.slug?.trim();
  if (slug) return encodeURIComponent(slug);
  return String(item.id);
}

/**
 * Locale-less path of a menu item page. Pass it to the locale-aware `Link` /
 * router from `@/i18n/navigation`, which add the `/vi` prefix themselves.
 */
export function menuItemDetailPath(item: Pick<MenuItem, "slug" | "id">): string {
  return `/menu/${menuItemDetailSegment(item)}`;
}

/** Locale-less path of the menu list (see `menuItemDetailPath`). */
export function menuListPath(
  category?: string | null,
  anchor?: string,
): string {
  const base = "/menu";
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
