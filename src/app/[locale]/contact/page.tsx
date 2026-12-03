import Contact from "@/views/Contact";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("contact");

export default async function LocaleContactPage() {
  const storeLocations = await getActiveStoreLocations();
  return <Contact storeLocations={storeLocations} />;
}

