import type { MenuItem } from "@/contexts/CartContext";
import { menuItemDetailPath } from "@/lib/menu-item-routes";
import { absoluteUrl, toMetaDescription } from "@/lib/seo-metadata";
import type { FoodContent } from "@/types/FoodContent";
import type { SiteCategory } from "@/types";
import {
  ORGANIZATION_REF,
  absoluteImageUrl,
  schemaLanguage,
} from "./shared";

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

function itemImages(item: MenuItem): string[] {
  const urls = [
    item.imageUrls?.["1024"] ?? item.imageUrl ?? null,
    ...(item.moreImages ?? []).map((image) => image.lg),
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
  const images = options.detailed ? itemImages(item) : [];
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
    ...(images.length > 0 ? { image: images } : {}),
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

/** The whole menu, grouped by category, for the `/menu` page. */
export function buildMenuNode(
  items: MenuItem[],
  categories: Pick<SiteCategory, "id" | "name" | "description">[],
  locale: string,
) {
  const sections = categories
    .map((category) => {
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
    })
    .filter((section) => section !== null);

  const menuUrl = absoluteUrl("/menu", locale);

  return {
    "@type": "Menu",
    "@id": `${menuUrl}#menu`,
    name: "Saigon Express Tasmania Menu",
    url: menuUrl,
    inLanguage: schemaLanguage(locale),
    provider: ORGANIZATION_REF,
    hasMenuSection: sections,
  };
}
