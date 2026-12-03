import JsonLd from "@/components/JsonLd";
import { buildHomeJsonLd } from "@/lib/json-ld/homepage";
import { getSiteContentSnapshot } from "@/lib/supabase/site-content";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";

type HomeJsonLdLoaderProps = {
  locale: string;
};

/** Organization, WebSite and one Restaurant per store. */
export default async function HomeJsonLdLoader({ locale }: HomeJsonLdLoaderProps) {
  const [storeLocations, siteContent] = await Promise.all([
    getActiveStoreLocations(),
    getSiteContentSnapshot(),
  ]);

  return (
    <JsonLd
      data={buildHomeJsonLd(storeLocations, {
        locale,
        settings: siteContent.settings,
      })}
    />
  );
}
