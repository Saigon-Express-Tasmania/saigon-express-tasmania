import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import OpenGraphTags from "@/components/OpenGraphTags";
import TrackViewItem from "@/components/TrackViewItem";
import {
  loadCateringItemForRequest,
  loadCateringItemPageData,
} from "@/lib/catering-item-page";
import {
  cateringItemDetailPath,
  cateringListPath,
} from "@/lib/catering-item-routes";
import {
  buildCateringProductNode,
  buildCateringProductOpenGraph,
} from "@/lib/json-ld/catering";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import { ProductCustomizationsProvider } from "@/contexts/ProductCustomizationsContext";
import {
  NOINDEX_ROBOTS,
  OG_IMAGES,
  buildPageMetadata,
  getSeoTranslations,
  toMetaDescription,
  withDescriptionSuffix,
} from "@/lib/seo-metadata";
import { permanentRedirect } from "@/i18n/navigation";
import { safeDecodeSegment } from "@/lib/route-segment";
import { findSlugRedirect } from "@/lib/supabase/slug-redirects";
import { pickMenuImageUrl } from "@/types";
import CateringItemView from "@/views/CateringItem";

type PageProps = {
  params: Promise<{ locale: string; itemId: string }>;
};

/**
 * None at build time: each item page renders on its first request and is then
 * served from the cache until the `catering-packs` tag is revalidated.
 *
 * `/catering/<id>` is not redirected to `/catering/<slug>`: links shared on
 * Facebook carry UTM tags in the query string, which a redirect from here would
 * drop (reading `searchParams` to keep them would make every page dynamic).
 * The page names `/catering/<slug>` as its canonical instead, as do the
 * sitemap and every internal link.
 */
export async function generateStaticParams() {
  return [];
}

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
    description: item.description?.trim()
      ? withDescriptionSuffix(
          item.description,
          t("cateringItem.descriptionSuffix"),
        )
      : toMetaDescription(
          t("cateringItem.fallbackDescription", { name: item.name }),
        ),
    image: imageUrl ? { url: imageUrl, alt: item.name } : OG_IMAGES.catering,
  });
}

export default async function LocaleCateringItemPage({ params }: PageProps) {
  const { locale, itemId } = await params;
  const data = await loadCateringItemPageData(itemId);
  if (!data) {
    // An item whose slug changed: its old address moves permanently.
    const moved = await findSlugRedirect(`/catering/${safeDecodeSegment(itemId)}`);
    if (moved) permanentRedirect({ href: moved, locale });
    notFound();
  }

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

  const productTags = buildCateringProductOpenGraph(item);

  return (
    <ProductCustomizationsProvider
      catalog={data.customizationsCatalog}
      categories={data.categoriesContent}
      categoryKey="name"
      kind="catering"
    >
      <JsonLd data={jsonLd} />
      <OpenGraphTags tags={productTags} />
      <TrackViewItem
        id={item.id}
        name={item.name}
        category={item.category}
        price={productTags["product:price:amount"]}
        channel="catering"
      />
      <PageMessages locale={locale} namespaces={["Catering", "CateringItem"]}>
        <CateringItemView item={item} packs={data.packs} />
      </PageMessages>
    </ProductCustomizationsProvider>
  );
}
