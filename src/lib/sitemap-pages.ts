import { cateringItemDetailPath } from "@/lib/catering-item-routes";
import { absoluteImageUrl } from "@/lib/json-ld/shared";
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
import { getSlugRedirects } from "@/lib/supabase/slug-redirects";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import { pickMenuImageUrl } from "@/types";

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
  /** Absolute URLs of the page's main pictures (image sitemap). */
  images?: string[];
  /**
   * Other locale-less paths that lead to this page: the item's id
   * (`/catering/31`) and slugs it had before. Only `/go/` links use them.
   */
  aliases?: string[];
};

function imageList(...urls: (string | null | undefined)[]): string[] | undefined {
  const list = urls
    .map((url) => url?.trim())
    .filter((url): url is string => Boolean(url))
    .map(absoluteImageUrl);
  return list.length ? list : undefined;
}

function aliasList(...paths: (string | null | undefined)[]): string[] | undefined {
  const list = paths.filter((path): path is string => Boolean(path));
  return list.length ? list : undefined;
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
    redirects,
  ] = await Promise.all([
    getMenuItems(),
    getCateringPacks(),
    getBlogPosts(),
    categoryPages("/menu", "menu", "alacarte"),
    categoryPages("/catering", "catering", "catering"),
    categoryPages("/wholesale/landing-shop", "wholesale", "wholesale"),
    getActiveStoreLocations(),
    getSlugRedirects(),
  ]);

  // Current path → the old paths that moved to it.
  const oldPaths = new Map<string, string[]>();
  for (const [from, to] of redirects) {
    oldPaths.set(to, [...(oldPaths.get(to) ?? []), from]);
  }

  return [
    ...STATIC_PATHS.map((path) => ({ path })),
    ...stores.map((store) => ({ path: storePagePath(store) })),
    ...menuCategories,
    ...cateringCategories,
    ...wholesaleCategories,
    ...menuItems.map((item) => {
      const path = menuItemDetailPath(item);
      return {
        path,
        lastModified: item.updatedAt,
        images: imageList(
          pickMenuImageUrl(item.imageUrls, [1920, 1024, 512, 256]) ?? item.imageUrl,
        ),
        aliases: aliasList(
          path !== `/menu/${item.id}` ? `/menu/${item.id}` : null,
          ...(oldPaths.get(path) ?? []),
        ),
      };
    }),
    ...cateringPacks.map((pack) => {
      const path = cateringItemDetailPath(pack);
      return {
        path,
        lastModified: pack.updatedAt,
        images: imageList(pack.img),
        aliases: aliasList(
          path !== `/catering/${pack.id}` ? `/catering/${pack.id}` : null,
          ...(oldPaths.get(path) ?? []),
        ),
      };
    }),
    ...posts.map((post) => {
      const path = `/news/${post.slug}`;
      return {
        path,
        lastModified: post.updatedAt ?? post.publishedAt,
        englishOnly: true,
        images: imageList(post.featuredImageUrl),
        aliases: aliasList(...(oldPaths.get(path) ?? [])),
      };
    }),
  ];
}
