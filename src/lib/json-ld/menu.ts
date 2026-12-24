import type { MenuItem } from "@/contexts/CartContext";
import { menuItemDetailPath } from "@/lib/menu-item-routes";
import { buildProductCatalogQuery } from "@/lib/product-catalog-page";
import { absoluteUrl, toMetaDescription } from "@/lib/seo-metadata";
import type { FoodContent } from "@/types/FoodContent";
import type { SiteCategory } from "@/types";
import { absoluteImageUrl, publisherNode, schemaLanguage } from "./shared";

const MENU_NAME = "Saigon Express Tasmania Menu";

/**
 * The menu as `Restaurant.hasMenu`. The full Menu node, with its sections and
 * dishes, is on `/menu`; the shared `@id` ties every store to it.
 */
export function menuReference(locale: string) {
  const url = absoluteUrl("/menu", locale);
  return { "@type": "Menu", "@id": `${url}#menu`, name: MENU_NAME, url };
}

const DIET_BY_FLAG: Partial<Record<keyof FoodContent, string>> = {
  is_vegan: "https://schema.org/VeganDiet",
  is_vegetarian: "https://schema.org/VegetarianDiet",
  is_gluten_free: "https://schema.org/GlutenFreeDiet",
  is_halal: "https://schema.org/HalalDiet",
  is_kosher: "https://schema.org/KosherDiet",
  is_lactose_free: "https://schema.org/LowLactoseDiet",
  is_low_sodium: "https://schema.org/LowSaltDiet",
};

const KILOJOULES_PER_CALORIE = 4.184;

function suitableForDiet(foodContent: FoodContent | undefined): string[] {
  if (!foodContent) return [];
  return (Object.keys(DIET_BY_FLAG) as (keyof FoodContent)[])
    .filter((flag) => foodContent[flag])
    .map((flag) => DIET_BY_FLAG[flag] as string);
}

/** The item's own photos (never the placeholder the menu shows without one). */
function itemImages(item: MenuItem, withGallery: boolean): string[] {
  const urls = [
    item.imageUrls?.["1024"] ?? item.imageUrl ?? null,
    ...(withGallery ? (item.moreImages ?? []).map((image) => image.lg) : []),
  ].filter((url): url is string => Boolean(url?.trim()));
  return Array.from(new Set(urls)).map(absoluteImageUrl);
}

/**
 * schema.org `MenuItem`. Prices are left out on purpose: the menu pages do
 * not display them, and structured data must match what the page shows.
 */
export function buildMenuItemNode(
  item: MenuItem,
  locale: string,
  options: { detailed?: boolean } = {},
) {
  const diets = suitableForDiet(item.foodContent);
  const description = item.description?.trim();
  // The full menu lists one photo per dish, like the menu cards; the dish's
  // own page lists its gallery as well.
  const images = itemImages(item, options.detailed === true);
  const calories =
    options.detailed && item.energy > 0
      ? Math.round(item.energy / KILOJOULES_PER_CALORIE)
      : null;

  return {
    "@type": "MenuItem",
    name: item.name,
    url: absoluteUrl(menuItemDetailPath(item), locale),
    ...(description
      ? {
          description: options.detailed
            ? description
            : toMetaDescription(description),
        }
      : {}),
    ...(images.length > 0
      ? { image: images.length === 1 ? images[0] : images }
      : {}),
    ...(diets.length > 0 ? { suitableForDiet: diets } : {}),
    ...(calories
      ? {
          nutrition: {
            "@type": "NutritionInformation",
            calories: `${calories} calories`,
          },
        }
      : {}),
  };
}

type MenuSectionCategory = Pick<SiteCategory, "id" | "name" | "description">;

/** One category and its dishes; `null` when the category has none. */
function buildMenuSectionNode(
  items: MenuItem[],
  category: MenuSectionCategory,
  locale: string,
) {
  const sectionItems = items.filter(
    (item) =>
      item.categoryId === category.id ||
      (item.categoryIds ?? []).includes(category.id),
  );
  if (sectionItems.length === 0) return null;

  const description = category.description?.trim();
  return {
    "@type": "MenuSection",
    name: category.name,
    ...(description ? { description } : {}),
    hasMenuItem: sectionItems.map((item) => buildMenuItemNode(item, locale)),
  };
}

/**
 * One category on its own page (`/menu?category=Pho`): the section with every
 * dish in it, as part of the menu. The address is the page's canonical one.
 */
export function buildMenuCategoryNode(
  items: MenuItem[],
  category: MenuSectionCategory & Pick<SiteCategory, "alias">,
  locale: string,
) {
  const section = buildMenuSectionNode(items, category, locale);
  if (!section) return null;

  const url = absoluteUrl(
    "/menu",
    locale,
    `?${buildProductCatalogQuery({ categoryAlias: category.alias })}`,
  );
  return {
    ...section,
    "@id": `${url}#menu-section`,
    url,
    inLanguage: schemaLanguage(locale),
    isPartOf: menuReference(locale),
  };
}

/** The whole menu, grouped by category, for the `/menu` page. */
export function buildMenuNode(
  items: MenuItem[],
  categories: MenuSectionCategory[],
  locale: string,
) {
  const sections = categories
    .map((category) => buildMenuSectionNode(items, category, locale))
    .filter((section) => section !== null);

  return {
    ...menuReference(locale),
    inLanguage: schemaLanguage(locale),
    // A whole node, not a bare `@id`: the Organization is only described in
    // full on the homepage, and a reference to it would not resolve here.
    provider: publisherNode(),
    hasMenuSection: sections,
  };
}
