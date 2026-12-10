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
  seoSlug,
  toMetaDescription,
  type StaticSeoPageKey,
} from "@/lib/seo-metadata";
import type { ShopCatalogSearchParams } from "@/lib/shop-catalog-page";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";

type CatalogMetadataProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopCatalogSearchParams>;
};

/** Catalog pages whose categories have their own title and description copy. */
type CatalogSeoPageKey = "menu" | "catering" | "wholesaleShop";

/** A category description is only used as the snippet when it is about us. */
const LOCAL_DESCRIPTION = /hobart|tasmania|saigon/i;

type SeoTranslator = Awaited<ReturnType<typeof getSeoTranslations>>;

/**
 * Title and description of a category page, written around the search phrase
 * people use for it ("pho hobart", "banh mi hobart", "{category} catering
 * hobart" — see the `seo_keywords` table, edited on the admin's SEO keywords
 * page).
 *
 * `Metadata.category.<page>.overrides.<category-slug>` in the messages holds
 * hand-written copy for the categories that matter most; every other category
 * falls back to the page's `title` / `description` template.
 */
function categorySeoCopy(
  t: SeoTranslator,
  key: CatalogSeoPageKey,
  category: { name: string; alias: string; description: string | null },
  label: string,
): { title: string; description: string } {
  const base = `category.${key}`;
  const override = `${base}.overrides.${seoSlug(category.alias || category.name)}`;
  // Catering categories are often already named "Lunch Catering Hobart".
  const namesItself = key === "catering" && /catering/i.test(label);

  let title: string;
  if (t.has(`${override}.title`)) {
    title = t(`${override}.title`);
  } else if (namesItself) {
    title = /hobart/i.test(label) ? label : `${label} Hobart`;
  } else {
    title = t(`${base}.title`, { category: label });
  }

  const own = category.description?.trim() ?? "";
  let description: string;
  if (t.has(`${override}.description`)) {
    description = t(`${override}.description`);
  } else if (own.length >= 60 && LOCAL_DESCRIPTION.test(own)) {
    description = toMetaDescription(own);
  } else {
    description = t(`${base}.description`, { category: label });
  }

  return { title, description };
}

/**
 * Metadata for a paginated, category-filtered catalog page (`/menu`,
 * `/catering`, `/wholesale/landing-shop`).
 *
 * - Each category and each page beyond the first is its own indexable URL with
 *   a self-referencing canonical and a distinct title.
 * - Search results (`?q=`) are `noindex, follow` and canonicalise without `q`.
 */
export function catalogPageMetadata(
  key: CatalogSeoPageKey & StaticSeoPageKey,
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

    const categoryCopy = category
      ? categorySeoCopy(t, key, category, categoryLabel)
      : null;

    let title = categoryCopy?.title ?? page.title;
    if (pageNumber > 1) {
      title = `${title} (${t("category.pageSuffix", { page: pageNumber })})`;
    }

    return buildPageMetadata({
      locale,
      path: page.path,
      title,
      description: categoryCopy?.description ?? page.description,
      image: page.image,
      query: query ? `?${query}` : "",
      noindex: Boolean(search),
    });
  };
}
