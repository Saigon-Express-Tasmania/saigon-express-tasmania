import type { MenuItem } from "@/contexts/CartContext";

/**
 * The dishes the homepage shows as best sellers. The section and the page's
 * structured data both use this, so they always name the same dishes.
 */
export function pickHomeBestSellers(
  menuItems: MenuItem[],
  limit = 4,
): MenuItem[] {
  return menuItems
    .filter((item) => Boolean(item.isAvailable) && Boolean(item.isPopular))
    .slice(0, limit);
}
