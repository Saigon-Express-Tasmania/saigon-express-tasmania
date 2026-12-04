import type { MetadataRoute } from "next";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/config/localize";
import { cateringItemDetailPath } from "@/lib/catering-item-routes";
import { menuItemDetailPath } from "@/lib/menu-item-routes";
import {
  buildProductCatalogQuery,
  resolveShopBarCategories,
} from "@/lib/product-catalog-page";
import { absoluteUrl, languageAlternates } from "@/lib/seo-metadata";
import { storePagePath } from "@/lib/store-pages";
import { getBlogPosts } from "@/lib/supabase/blog-posts";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { getCateringPacks } from "@/lib/supabase/catering-packs";
import { getMenuItems } from "@/lib/supabase/menu";
import { getPopulatedCategoryIdsByProductType } from "@/lib/supabase/product-categories";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";

/** Regenerate hourly so new products, posts and categories appear without a deploy. */
export const revalidate = 3600;

/** Indexable static pages (locale-less paths). Private areas are left out. */
const STATIC_PATHS = [
  "/",
  "/menu",
  "/catering",
  "/wholesale",
  "/wholesale/landing-shop",
  "/franchise",
  "/stores",
  "/our-story",
  "/news",
  "/faq",
  "/nutrition",
  "/promotions",
  "/careers",
  "/contact",
  "/get-the-app",
  "/privacy-policy",
  "/terms-of-service",
] as const;

type SitemapPage = {
  /** Locale-less path. */
  path: string;
  /** Canonical query string including `?`. */
  query?: string;
  /** Real last change; omitted when unknown rather than faked. */
  lastModified?: string | null;
  /**
   * The content exists in English only (blog posts): one entry, no hreflang,
   * matching the page's canonical (see `contentLocale` in buildPageMetadata).
   */
  englishOnly?: boolean;
};

/** One entry per locale, each listing every language version (hreflang). */
function toEntries({ path, query = "", lastModified, englishOnly }: SitemapPage): MetadataRoute.Sitemap {
  if (englishOnly) {
    return [{ url: absoluteUrl(path, DEFAULT_LOCALE, query), ...(lastModified ? { lastModified } : {}) }];
  }
  const languages = languageAlternates(path, query);

  return SUPPORTED_LOCALES.map((locale) => ({
    url: absoluteUrl(path, locale, query),
    ...(lastModified ? { lastModified } : {}),
    alternates: { languages },
  }));
}

async function categoryPages(
  path: string,
  categoryKind: string,
  productType: Parameters<typeof getPopulatedCategoryIdsByProductType>[0],
): Promise<SitemapPage[]> {
  const [catalog, populatedIds] = await Promise.all([
    getCategoryCatalogByKind(categoryKind),
    getPopulatedCategoryIdsByProductType(productType),
  ]);

  return resolveShopBarCategories(catalog.categories, populatedIds).map(
    (category) => ({
      path,
      // Same encoding as the on-page category links and canonicals.
      query: `?${buildProductCatalogQuery({ categoryAlias: category.alias })}`,
    }),
  );
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [
    menuItems,
    cateringPacks,
    posts,
    menuCategories,
    cateringCategories,
    wholesaleCategories,
    stores,
  ] = await Promise.all([
    getMenuItems(),
    getCateringPacks(),
    getBlogPosts(),
    categoryPages("/menu", "menu", "alacarte"),
    categoryPages("/catering", "catering", "catering"),
    categoryPages("/wholesale/landing-shop", "wholesale", "wholesale"),
    getActiveStoreLocations(),
  ]);

  const pages: SitemapPage[] = [
    ...STATIC_PATHS.map((path) => ({ path })),
    ...stores.map((store) => ({ path: storePagePath(store) })),
    ...menuCategories,
    ...cateringCategories,
    ...wholesaleCategories,
    ...menuItems.map((item) => ({
      path: menuItemDetailPath(item),
      lastModified: item.updatedAt,
    })),
    ...cateringPacks.map((pack) => ({
      path: cateringItemDetailPath(pack),
      lastModified: pack.updatedAt,
    })),
    ...posts.map((post) => ({
      path: `/news/${post.slug}`,
      lastModified: post.updatedAt ?? post.publishedAt,
      englishOnly: true,
    })),
  ];

  return pages.flatMap(toEntries);
}
