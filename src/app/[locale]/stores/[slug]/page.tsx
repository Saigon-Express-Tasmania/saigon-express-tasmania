import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import OpenGraphTags from "@/components/OpenGraphTags";
import PageMessages from "@/components/PageMessages";
import { resolvePickupStoreMapEmbedUrl } from "@/lib/google-maps-embed";
import {
  buildPostalAddress,
  buildStorePageJsonLd,
} from "@/lib/json-ld/homepage";
import {
  buildProductCatalogQuery,
  resolveShopBarCategories,
} from "@/lib/product-catalog-page";
import {
  NOINDEX_ROBOTS,
  OG_IMAGES,
  absoluteUrl,
  buildPageMetadata,
  getSeoTranslations,
} from "@/lib/seo-metadata";
import {
  findStoreBySlug,
  storeDirectionsUrl,
  storePageInfo,
  storeSlug,
  storeWeeklyHours,
} from "@/lib/store-pages";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { getPopulatedCategoryIdsByProductType } from "@/lib/supabase/product-categories";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import StoreDetail from "@/views/StoreDetail";

type PageProps = {
  params: Promise<{ locale: string; slug: string }>;
};

/**
 * Prerender every store's page, like `/stores`. A store added later is rendered
 * on its first request.
 */
export async function generateStaticParams() {
  const stores = await getActiveStoreLocations();
  return stores.map((store) => ({ slug: storeSlug(store) }));
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale, slug } = await params;
  const [stores, t] = await Promise.all([
    getActiveStoreLocations(),
    getSeoTranslations(locale),
  ]);
  const store = findStoreBySlug(stores, slug);
  if (!store) {
    return { title: t("store.notFoundTitle"), robots: NOINDEX_ROBOTS };
  }

  const info = storePageInfo(store);
  const suburb = store.suburb ?? info.area;

  return buildPageMetadata({
    locale,
    path: info.path,
    // "Vietnamese Restaurant North Hobart": the suburb search for this store.
    title: info.copyKey
      ? t(`store.${info.copyKey}.title`)
      : t("store.genericTitle", { suburb }),
    description: info.copyKey
      ? t(`store.${info.copyKey}.description`)
      : t("store.genericDescription", { name: info.displayName, suburb }),
    image: { ...OG_IMAGES.home, alt: info.displayName },
    geo: { placename: suburb, lat: store.lat, lng: store.lng },
  });
}

export default async function LocaleStorePage({ params }: PageProps) {
  const { locale, slug } = await params;
  const [stores, categoryCatalog, populatedIds, tCrumbs] = await Promise.all([
    getActiveStoreLocations(),
    getCategoryCatalogByKind("menu"),
    getPopulatedCategoryIdsByProductType("alacarte"),
    getTranslations({ locale, namespace: "Breadcrumbs" }),
  ]);

  const store = findStoreBySlug(stores, slug);
  if (!store) notFound();

  const info = storePageInfo(store);
  const address = buildPostalAddress(store.address, store.suburb);

  const menuCategories = resolveShopBarCategories(
    categoryCatalog.categories,
    populatedIds,
  ).map((category) => ({
    name: category.name,
    href: `/menu?${buildProductCatalogQuery({ categoryAlias: category.alias })}`,
  }));

  const otherStores = stores
    .filter((other) => other.id !== store.id)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((other) => {
      const otherInfo = storePageInfo(other);
      return {
        name: otherInfo.displayName,
        href: otherInfo.path,
        detail: other.address,
      };
    });

  return (
    <>
      <JsonLd
        // Mirrors the visible breadcrumb trail in views/StoreDetail.tsx.
        data={buildStorePageJsonLd(store, locale, [
          { name: tCrumbs("home"), path: "/" },
          { name: tCrumbs("stores"), path: "/stores" },
          { name: info.displayName, path: info.path },
        ])}
      />
      <OpenGraphTags
        tags={{
          "place:location:latitude": store.lat,
          "place:location:longitude": store.lng,
          "business:contact_data:street_address": address.streetAddress,
          "business:contact_data:locality": address.addressLocality,
          "business:contact_data:region": address.addressRegion,
          "business:contact_data:postal_code": address.postalCode,
          "business:contact_data:country_name": "Australia",
          "business:contact_data:phone_number": store.phone,
          "business:contact_data:website": absoluteUrl(info.path, locale),
        }}
      />
      <PageMessages locale={locale} namespaces={["StorePage"]}>
        <StoreDetail
          store={store}
          info={info}
          hours={storeWeeklyHours(store.hours)}
          mapEmbedUrl={resolvePickupStoreMapEmbedUrl(store)}
          directionsUrl={storeDirectionsUrl(store)}
          menuCategories={menuCategories}
          otherStores={otherStores}
        />
      </PageMessages>
    </>
  );
}
