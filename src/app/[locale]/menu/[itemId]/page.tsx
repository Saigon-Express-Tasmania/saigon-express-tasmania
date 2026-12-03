import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import { ProductCustomizationsProvider } from "@/contexts/ProductCustomizationsContext";
import { permanentRedirect } from "@/i18n/navigation";
import { buildMenuItemNode } from "@/lib/json-ld/menu";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import { menuCategoryUrlParam } from "@/lib/menu-category-url";
import { loadMenuItemForRequest, loadMenuItemPageData } from "@/lib/menu-item-page";
import {
  menuItemDetailPath,
  menuItemDetailSegment,
  menuListPath,
  parseNumericMenuItemId,
} from "@/lib/menu-item-routes";
import {
  NOINDEX_ROBOTS,
  buildPageMetadata,
  getSeoTranslations,
  toMetaDescription,
} from "@/lib/seo-metadata";
import { pickMenuImageUrl } from "@/types";
import MenuItemView from "@/views/MenuItem";

type PageProps = {
  params: Promise<{ locale: string; itemId: string }>;
};

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale, itemId } = await params;
  const [item, t] = await Promise.all([
    loadMenuItemForRequest(itemId),
    getSeoTranslations(locale),
  ]);
  if (!item) {
    return { title: t("menuItem.notFoundTitle"), robots: NOINDEX_ROBOTS };
  }

  const imageUrl =
    pickMenuImageUrl(item.imageUrls, [1024, 1920, 512, 256]) ?? item.imageUrl;

  return buildPageMetadata({
    locale,
    path: menuItemDetailPath(item),
    title: item.name,
    description: toMetaDescription(
      item.description?.trim() ||
        t("menuItem.fallbackDescription", { name: item.name }),
    ),
    image: imageUrl ? { url: imageUrl, alt: item.name } : undefined,
  });
}

export default async function LocaleMenuItemPage({ params }: PageProps) {
  const { locale, itemId } = await params;
  const data = await loadMenuItemPageData(itemId);
  if (!data) notFound();

  // One URL per item: `/menu/<id>` permanently redirects to `/menu/<slug>`.
  if (
    parseNumericMenuItemId(itemId) !== null &&
    menuItemDetailSegment(data.item) !== itemId
  ) {
    permanentRedirect({ href: menuItemDetailPath(data.item), locale });
  }

  const { item } = data;
  const tCrumbs = await getTranslations({ locale, namespace: "Breadcrumbs" });
  const jsonLd = schemaGraph(
    buildMenuItemNode(item, locale, { detailed: true }),
    // Mirrors the visible breadcrumb trail in views/MenuItem.tsx.
    buildBreadcrumbList(
      [
        { name: tCrumbs("home"), path: "/" },
        { name: tCrumbs("menu"), path: "/menu" },
        ...(item.category
          ? [
              {
                name: item.category,
                path: menuListPath(
                  menuCategoryUrlParam(data.categoriesContent, item.category) ??
                    item.category,
                ),
              },
            ]
          : []),
        { name: item.name, path: menuItemDetailPath(item) },
      ],
      locale,
    ),
  );

  return (
    <ProductCustomizationsProvider
      catalog={data.customizationsCatalog}
      categories={data.categoriesContent}
    >
      <JsonLd data={jsonLd} />
      <MenuItemView
        item={item}
        menuItems={data.menuItems}
        categoriesContent={data.categoriesContent}
        storeLocations={data.storeLocations}
      />
    </ProductCustomizationsProvider>
  );
}
