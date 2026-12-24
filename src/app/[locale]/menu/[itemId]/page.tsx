import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import TrackViewItem from "@/components/TrackViewItem";
import { ProductCustomizationsProvider } from "@/contexts/ProductCustomizationsContext";
import { permanentRedirect } from "@/i18n/navigation";
import { buildMenuItemNode } from "@/lib/json-ld/menu";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import { menuCategoryUrlParam } from "@/lib/menu-category-url";
import { loadMenuItemForRequest, loadMenuItemPageData } from "@/lib/menu-item-page";
import { getRelatedMenuItems } from "@/lib/menu-related-items";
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
  withDescriptionSuffix,
} from "@/lib/seo-metadata";
import { safeDecodeSegment } from "@/lib/route-segment";
import { findSlugRedirect } from "@/lib/supabase/slug-redirects";
import { pickMenuImageUrl } from "@/types";
import MenuItemView from "@/views/MenuItem";

type PageProps = {
  params: Promise<{ locale: string; itemId: string }>;
};

/**
 * None at build time: each item page renders on its first request and is then
 * served from the cache until the `menu` tag is revalidated.
 */
export async function generateStaticParams() {
  return [];
}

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
    // "Chicken Pho Hobart": dish searches are local ("pho hobart").
    title: /hobart/i.test(item.name)
      ? item.name
      : t("menuItem.title", { name: item.name }),
    description: item.description?.trim()
      ? withDescriptionSuffix(
          item.description,
          t("menuItem.descriptionSuffix"),
        )
      : toMetaDescription(
          t("menuItem.fallbackDescription", { name: item.name }),
        ),
    image: imageUrl ? { url: imageUrl, alt: item.name } : undefined,
  });
}

export default async function LocaleMenuItemPage({ params }: PageProps) {
  const { locale, itemId } = await params;
  const data = await loadMenuItemPageData(itemId);
  if (!data) {
    // An item whose slug changed: its old address moves permanently.
    const moved = await findSlugRedirect(`/menu/${safeDecodeSegment(itemId)}`);
    if (moved) permanentRedirect({ href: moved, locale });
    notFound();
  }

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
      <TrackViewItem
        id={item.id}
        name={item.name}
        category={item.category}
        price={item.price}
        channel="menu"
      />
      <MenuItemView
        item={item}
        relatedItems={getRelatedMenuItems(item, data.menuItems)}
        categoriesContent={data.categoriesContent}
        storeLocations={data.storeLocations}
      />
    </ProductCustomizationsProvider>
  );
}
