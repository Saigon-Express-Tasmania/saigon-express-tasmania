import { Suspense } from "react";
import JsonLd from "@/components/JsonLd";
import { ProductCustomizationsProvider } from "@/contexts/ProductCustomizationsContext";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { getMenuItems, getMenuItemsPage } from "@/lib/supabase/menu";
import { getPopulatedCategoryIdsByProductType } from "@/lib/supabase/product-categories";
import { getProductCustomizationsCatalog } from "@/lib/supabase/product-customizations";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import {
  PRODUCT_CATALOG_PAGE_SIZE,
  buildProductCatalogPageResult,
} from "@/lib/product-catalog-page";
import {
  redirectIfCatalogPageOutOfRange,
  resolveShopCatalogQueryOrRedirect,
  type ShopCatalogSearchParams,
} from "@/lib/shop-catalog-page";
import { catalogPageMetadata } from "@/lib/seo-catalog-metadata";
import { buildMenuNode } from "@/lib/json-ld/menu";
import { SCHEMA_CONTEXT } from "@/lib/json-ld/shared";
import Menu from "@/views/Menu";

export const generateMetadata = catalogPageMetadata("menu", "menu");

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<ShopCatalogSearchParams>;
};

export default async function LocaleMenuPage({
  params,
  searchParams,
}: PageProps) {
  const [{ locale }, sp] = await Promise.all([params, searchParams]);

  const [categoryCatalog, populatedIds] = await Promise.all([
    getCategoryCatalogByKind("menu"),
    getPopulatedCategoryIdsByProductType("alacarte"),
  ]);

  const { categories: categoriesContent, categoryGroups } = categoryCatalog;
  const resolved = resolveShopCatalogQueryOrRedirect({
    searchParams: sp,
    pathname: "/menu",
    locale,
    categories: categoriesContent,
    populatedIds,
  });

  const [productPage, storeLocations, customizationsCatalog] =
    await Promise.all([
      resolved.empty
        ? Promise.resolve(
            buildProductCatalogPageResult([], 0, 1, PRODUCT_CATALOG_PAGE_SIZE),
          )
        : getMenuItemsPage(resolved.pageParams, categoriesContent),
      getActiveStoreLocations(),
      getProductCustomizationsCatalog(),
    ]);

  redirectIfCatalogPageOutOfRange({
    resolved,
    totalPages: productPage.totalPages,
    pathname: "/menu",
    locale,
  });

  // The complete menu as structured data, on the canonical `/menu` URL only
  // (not on category, paginated or search variants).
  const isCanonicalMenu =
    !resolved.empty &&
    resolved.category == null &&
    productPage.page === 1 &&
    !resolved.search;
  const menuJsonLd = isCanonicalMenu
    ? {
        "@context": SCHEMA_CONTEXT,
        ...buildMenuNode(await getMenuItems(), resolved.barCategories, locale),
      }
    : null;

  return (
    <ProductCustomizationsProvider
      catalog={customizationsCatalog}
      categories={categoriesContent}
    >
      <JsonLd data={menuJsonLd} />
      <Suspense fallback={null}>
        <Menu
          menuItems={productPage.items}
          storeLocations={storeLocations}
          categoriesContent={categoriesContent}
          categoryGroups={categoryGroups}
          barCategories={resolved.barCategories}
          activeCategoryId={
            resolved.empty ? null : (resolved.category?.id ?? null)
          }
          page={productPage.page}
          pageSize={productPage.pageSize}
          totalCount={productPage.totalCount}
          totalPages={productPage.totalPages}
          initialSearch={resolved.search}
        />
      </Suspense>
    </ProductCustomizationsProvider>
  );
}
