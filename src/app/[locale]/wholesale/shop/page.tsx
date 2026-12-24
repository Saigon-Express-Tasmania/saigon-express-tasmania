import { Suspense } from "react";
import PageMessages from "@/components/PageMessages";
import WholesaleShop from "@/views/WholesaleShop";
import { getPopulatedCategoryIdsByProductType } from "@/lib/supabase/product-categories";
import { loadWholesaleCatalogPageData } from "@/lib/wholesale-page";
import {
  PRODUCT_CATALOG_PAGE_SIZE,
  buildProductCatalogPageResult,
} from "@/lib/product-catalog-page";
import {
  resolveShopCatalogQueryOrRedirect,
  type ShopCatalogSearchParams,
} from "@/lib/shop-catalog-page";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { NOINDEX_METADATA } from "@/lib/seo-metadata";

export const metadata = NOINDEX_METADATA;

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopCatalogSearchParams>;
};

export default async function LocaleWholesaleShopPage({
  params,
  searchParams,
}: PageProps) {
  const [{ locale }, sp] = await Promise.all([params, searchParams]);

  const [categoryCatalog, populatedIds] = await Promise.all([
    getCategoryCatalogByKind("wholesale"),
    getPopulatedCategoryIdsByProductType("wholesale"),
  ]);
  const { categories: categoriesContent, categoryGroups } = categoryCatalog;

  const resolved = resolveShopCatalogQueryOrRedirect({
    searchParams: sp,
    pathname: "/wholesale/shop",
    locale,
    categories: categoriesContent,
    populatedIds,
  });

  if (resolved.empty) {
    const empty = buildProductCatalogPageResult(
      [],
      0,
      1,
      PRODUCT_CATALOG_PAGE_SIZE,
    );
    return (
      <PageMessages locale={locale} namespaces={["WholesaleShop"]}>
        <Suspense fallback={null}>
          <WholesaleShop
            products={[]}
            inventory={[]}
            categoriesContent={categoriesContent}
            categoryGroups={categoryGroups}
            barCategories={resolved.barCategories}
            activeCategoryId={null}
            page={empty.page}
            pageSize={empty.pageSize}
            totalCount={empty.totalCount}
            totalPages={empty.totalPages}
            initialSearch={resolved.search}
          />
        </Suspense>
      </PageMessages>
    );
  }

  const data = await loadWholesaleCatalogPageData(resolved.pageParams, {
    categories: categoriesContent,
    categoryGroups,
  });

  return (
    <PageMessages locale={locale} namespaces={["WholesaleShop"]}>
      <Suspense fallback={null}>
        <WholesaleShop
          products={data.products}
          inventory={data.inventory}
          categoriesContent={data.categoriesContent}
          categoryGroups={data.categoryGroups}
          barCategories={resolved.barCategories}
          activeCategoryId={resolved.category?.id ?? null}
          page={data.page}
          pageSize={data.pageSize}
          totalCount={data.totalCount}
          totalPages={data.totalPages}
          initialSearch={resolved.search}
        />
      </Suspense>
    </PageMessages>
  );
}
