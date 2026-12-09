import { cateringItemDetailPath } from "@/lib/catering-item-routes";
import { menuItemDetailPath } from "@/lib/menu-item-routes";
import {
  buildProductCatalogQuery,
  resolveShopBarCategories,
} from "@/lib/product-catalog-page";
import { storePagePath } from "@/lib/store-pages";
import { getBlogPosts } from "@/lib/supabase/blog-posts";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { getCateringPacks } from "@/lib/supabase/catering-packs";
import { getMenuItems } from "@/lib/supabase/menu";
import { getPopulatedCategoryIdsByProductType } from "@/lib/supabase/product-categories";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";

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

export type SitemapPage = {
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

/**
 * Every page in the sitemap, locale-less. Also the list of pages a `/go/` link
 * may lead to (`app/[locale]/go/[campaign]/[[...path]]/route.ts`).
 */
export async function getSitemapPages(): Promise<SitemapPage[]> {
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

  return [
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
}
