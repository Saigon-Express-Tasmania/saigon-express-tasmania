import type { Metadata } from "next";
import {
  buildProductCatalogQuery,
  parseCatalogCategoryParam,
  parseCatalogPageParam,
  parseCatalogSearchParam,
} from "@/lib/product-catalog-page";
import {
  buildPageMetadata,
  getSeoTranslations,
  getStaticPageSeo,
  type StaticSeoPageKey,
} from "@/lib/seo-metadata";
import type { ShopCatalogSearchParams } from "@/lib/shop-catalog-page";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";

type CatalogMetadataProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopCatalogSearchParams>;
};

/**
 * Metadata for a paginated, category-filtered catalog page (`/menu`,
 * `/catering`, `/wholesale/landing-shop`).
 *
 * - Each category and each page beyond the first is its own indexable URL with
 *   a self-referencing canonical and a distinct title.
 * - Search results (`?q=`) are `noindex, follow` and canonicalise without `q`.
 */
export function catalogPageMetadata(
  key: StaticSeoPageKey,
  categoryKind: Parameters<typeof getCategoryCatalogByKind>[0],
) {
  return async function generateMetadata({
    params,
    searchParams,
  }: CatalogMetadataProps): Promise<Metadata> {
    const [{ locale }, sp] = await Promise.all([params, searchParams]);
    const [page, t] = await Promise.all([
      getStaticPageSeo(key, locale),
      getSeoTranslations(locale),
    ]);

    const categoryParam = parseCatalogCategoryParam(sp.category);
    const pageNumber = parseCatalogPageParam(sp.page);
    const search = parseCatalogSearchParam(sp.q);

    const catalog = categoryParam
      ? await getCategoryCatalogByKind(categoryKind)
      : null;
    const category =
      catalog?.categories.find((item) => item.alias === categoryParam) ?? null;

    // Two groups can each hold a category of the same name ("Grazing" under
    // both Lunch and Afternoon Tea); name the group so the titles differ.
    let categoryLabel = category?.name ?? "";
    if (category && catalog) {
      const sharesName = catalog.categories.some(
        (item) => item.id !== category.id && item.name === category.name,
      );
      const group = catalog.categoryGroups.find(
        (item) => item.id === category.categoryGroupId,
      );
      if (sharesName && group?.name) {
        categoryLabel = `${group.name}: ${category.name}`;
      }
    }

    const query = buildProductCatalogQuery({
      categoryAlias: category?.alias,
      page: pageNumber > 1 ? pageNumber : undefined,
    });

    let title = category
      ? t("category.title", { category: categoryLabel, page: page.title })
      : page.title;
    if (pageNumber > 1) {
      title = `${title} (${t("category.pageSuffix", { page: pageNumber })})`;
    }

    return buildPageMetadata({
      locale,
      path: page.path,
      title,
      description: category?.description?.trim() || page.description,
      image: page.image,
      query: query ? `?${query}` : "",
      noindex: Boolean(search),
    });
  };
}
