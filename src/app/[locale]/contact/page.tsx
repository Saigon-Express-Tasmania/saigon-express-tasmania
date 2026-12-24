import PageMessages from "@/components/PageMessages";
import Contact from "@/views/Contact";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("contact");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function LocaleContactPage({ params }: PageProps) {
  const [{ locale }, storeLocations] = await Promise.all([
    params,
    getActiveStoreLocations(),
  ]);
  return (
    <PageMessages locale={locale} namespaces={["Contact"]}>
      <Contact storeLocations={storeLocations} />
    </PageMessages>
  );
}

