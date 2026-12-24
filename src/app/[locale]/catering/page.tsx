import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import { ProductCustomizationsProvider } from "@/contexts/ProductCustomizationsContext";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { getCateringPacksPage } from "@/lib/supabase/catering-packs";
import { getPopulatedCategoryIdsByProductType } from "@/lib/supabase/product-categories";
import { getProductCustomizationsCatalog } from "@/lib/supabase/product-customizations";
import {
  PRODUCT_CATALOG_PAGE_SIZE,
  buildProductCatalogPageResult,
  buildProductCatalogQuery,
} from "@/lib/product-catalog-page";
import {
  redirectIfCatalogPageOutOfRange,
  resolveShopCatalogQueryOrRedirect,
  type ShopCatalogSearchParams,
} from "@/lib/shop-catalog-page";
import { resolveCateringCategoryFromUrlParam } from "@/lib/catering-category-url";
import { cateringItemDetailPath } from "@/lib/catering-item-routes";
import { buildServiceNode } from "@/lib/json-ld/services";
import { buildItemListNode, schemaGraph } from "@/lib/json-ld/shared";
import { catalogPageMetadata } from "@/lib/seo-catalog-metadata";
import { absoluteUrl, getStaticPageSeo } from "@/lib/seo-metadata";
import Catering from "@/views/Catering";

export const generateMetadata = catalogPageMetadata("catering", "catering");

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopCatalogSearchParams>;
};

export default async function LocalizedCateringPage({
  params,
  searchParams,
}: PageProps) {
  const [{ locale }, sp] = await Promise.all([params, searchParams]);

  const [categoryCatalog, populatedIds] = await Promise.all([
    getCategoryCatalogByKind("catering"),
    getPopulatedCategoryIdsByProductType("catering"),
  ]);

  const { categories: categoriesContent, categoryGroups } = categoryCatalog;
  const resolved = resolveShopCatalogQueryOrRedirect({
    searchParams: sp,
    pathname: "/catering",
    locale,
    categories: categoriesContent,
    populatedIds,
    resolveCategory: resolveCateringCategoryFromUrlParam,
  });

  const [productPage, customizationsCatalog, seo] = await Promise.all([
    resolved.empty
      ? Promise.resolve(
          buildProductCatalogPageResult([], 0, 1, PRODUCT_CATALOG_PAGE_SIZE),
        )
      : getCateringPacksPage(resolved.pageParams, categoriesContent),
    getProductCustomizationsCatalog(),
    getStaticPageSeo("catering", locale),
  ]);

  redirectIfCatalogPageOutOfRange({
    resolved,
    totalPages: productPage.totalPages,
    pathname: "/catering",
    locale,
  });

  // The same query string as the page's canonical address.
  const catalogQuery = buildProductCatalogQuery({
    categoryAlias: resolved.empty ? null : resolved.category?.alias,
    page: productPage.page,
  });
  const jsonLd = schemaGraph(
    buildServiceNode({
      path: "/catering",
      locale,
      name: `Saigon Express Catering — ${seo.title}`,
      serviceType: "Catering",
      description: seo.description,
      audience: "Offices, corporate events, parties and private functions",
    }),
    // The catering items this page lists, each linking to its own page,
    // where the Product (photos, price) is described. Not on search results.
    resolved.search
      ? null
      : buildItemListNode({
          pageUrl: absoluteUrl(
            "/catering",
            locale,
            catalogQuery ? `?${catalogQuery}` : "",
          ),
          name:
            resolved.empty || !resolved.category
              ? seo.title
              : `${resolved.category.name} – ${seo.title}`,
          items: productPage.items.map((pack) => ({
            name: pack.name,
            url: absoluteUrl(cateringItemDetailPath(pack), locale),
          })),
        }),
  );

  return (
    <ProductCustomizationsProvider
      catalog={customizationsCatalog}
      categories={categoriesContent}
      categoryKey="name"
      kind="catering"
    >
      <JsonLd data={jsonLd} />
      <PageMessages locale={locale} namespaces={["Catering"]}>
        <Catering
          packs={productPage.items}
          categoriesContent={categoriesContent}
          categoryGroups={categoryGroups}
          barCategories={resolved.barCategories}
          activeCategoryId={resolved.empty ? null : (resolved.category?.id ?? null)}
          page={productPage.page}
          pageSize={productPage.pageSize}
          totalCount={productPage.totalCount}
          totalPages={productPage.totalPages}
          initialSearch={resolved.search}
        />
      </PageMessages>
    </ProductCustomizationsProvider>
  );
}
