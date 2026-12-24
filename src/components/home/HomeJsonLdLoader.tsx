import JsonLd from "@/components/JsonLd";
import { pickHomeBestSellers } from "@/lib/home-best-sellers";
import { buildHomeJsonLd } from "@/lib/json-ld/homepage";
import { getMenuItems } from "@/lib/supabase/menu";
import { getSiteContentSnapshot } from "@/lib/supabase/site-content";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import { getTranslations } from "next-intl/server";

type HomeJsonLdLoaderProps = {
  locale: string;
};

/**
 * Organization, WebSite, one Restaurant per store and the best sellers the
 * page shows (the same dishes as `HomeBestSellersSection`).
 */
export default async function HomeJsonLdLoader({ locale }: HomeJsonLdLoaderProps) {
  const [storeLocations, siteContent, menuItems, t] = await Promise.all([
    getActiveStoreLocations(),
    getSiteContentSnapshot(),
    getMenuItems(),
    getTranslations({ locale, namespace: "Home" }),
  ]);

  return (
    <JsonLd
      data={buildHomeJsonLd(storeLocations, {
        locale,
        settings: siteContent.settings,
        bestSellers: {
          name: t("bestSellers.title"),
          items: pickHomeBestSellers(menuItems),
        },
      })}
    />
  );
}
