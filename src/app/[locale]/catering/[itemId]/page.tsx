import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import {
  loadCateringItemForRequest,
  loadCateringItemPageData,
} from "@/lib/catering-item-page";
import {
  cateringItemDetailPath,
  cateringListPath,
} from "@/lib/catering-item-routes";
import { buildCateringProductNode } from "@/lib/json-ld/catering";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import { ProductCustomizationsProvider } from "@/contexts/ProductCustomizationsContext";
import {
  NOINDEX_ROBOTS,
  OG_IMAGES,
  buildPageMetadata,
  getSeoTranslations,
  toMetaDescription,
} from "@/lib/seo-metadata";
import { pickMenuImageUrl } from "@/types";
import CateringItemView from "@/views/CateringItem";

type PageProps = {
  params: Promise<{ locale: string; itemId: string }>;
};

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale, itemId } = await params;
  const [item, t] = await Promise.all([
    loadCateringItemForRequest(itemId),
    getSeoTranslations(locale),
  ]);
  if (!item) {
    return { title: t("cateringItem.notFoundTitle"), robots: NOINDEX_ROBOTS };
  }

  const imageUrl =
    pickMenuImageUrl(item.imageUrls, [1024, 1920, 512, 256]) ?? item.img;

  return buildPageMetadata({
    locale,
    path: cateringItemDetailPath(item),
    title: t("cateringItem.title", { name: item.name }),
    description: toMetaDescription(
      item.description?.trim() ||
        t("cateringItem.fallbackDescription", { name: item.name }),
    ),
    image: imageUrl ? { url: imageUrl, alt: item.name } : OG_IMAGES.catering,
  });
}

export default async function LocaleCateringItemPage({ params }: PageProps) {
  const { locale, itemId } = await params;
  const data = await loadCateringItemPageData(itemId);
  if (!data) notFound();

  const { item } = data;
  const tCrumbs = await getTranslations({ locale, namespace: "Breadcrumbs" });
  const jsonLd = schemaGraph(
    buildCateringProductNode(item, locale),
    // Mirrors the visible breadcrumb trail in views/CateringItem.tsx.
    buildBreadcrumbList(
      [
        { name: tCrumbs("home"), path: "/" },
        { name: tCrumbs("catering"), path: "/catering" },
        ...(item.categoryAlias
          ? [
              {
                name: item.category,
                path: cateringListPath(item.categoryAlias),
              },
            ]
          : []),
        { name: item.name, path: cateringItemDetailPath(item) },
      ],
      locale,
    ),
  );

  return (
    <ProductCustomizationsProvider
      catalog={data.customizationsCatalog}
      categories={data.categoriesContent}
      categoryKey="name"
      kind="catering"
    >
      <JsonLd data={jsonLd} />
      <CateringItemView item={item} packs={data.packs} />
    </ProductCustomizationsProvider>
  );
}
