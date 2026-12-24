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
import { buildMenuCategoryNode, buildMenuNode } from "@/lib/json-ld/menu";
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

  // Structured data on first, unsearched pages only: the complete menu on
  // `/menu`, and one category with all its dishes on `/menu?category=…`.
  let menuJsonLd: object | null = null;
  if (!resolved.empty && productPage.page === 1 && !resolved.search) {
    const node = resolved.category
      ? buildMenuCategoryNode(await getMenuItems(), resolved.category, locale)
      : buildMenuNode(await getMenuItems(), resolved.barCategories, locale);
    menuJsonLd = node ? { "@context": SCHEMA_CONTEXT, ...node } : null;
  }

  return (
    <ProductCustomizationsProvider
      catalog={customizationsCatalog}
      categories={categoriesContent}
    >
      <JsonLd data={menuJsonLd} />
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
    </ProductCustomizationsProvider>
  );
}
