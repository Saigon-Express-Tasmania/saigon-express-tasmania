import JsonLd from "@/components/JsonLd";
import { buildStoresJsonLd } from "@/lib/json-ld/homepage";
import { staticPageMetadata } from "@/lib/seo-metadata";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import StoreFinder from "@/views/StoreFinder";

export const generateMetadata = staticPageMetadata("stores");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function LocaleStoresPage({ params }: PageProps) {
  const [{ locale }, stores] = await Promise.all([
    params,
    getActiveStoreLocations(),
  ]);

  return (
    <>
      <JsonLd data={buildStoresJsonLd(stores, locale)} />
      <StoreFinder stores={stores} />
    </>
  );
}
