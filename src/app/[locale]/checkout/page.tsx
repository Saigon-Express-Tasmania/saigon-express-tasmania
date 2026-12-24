import PageMessages from "@/components/PageMessages";
import Checkout from "@/views/Checkout";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";

export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

type PageProps = {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ storeId?: string }>;
};

export default async function LocaleCheckoutPage({
  params,
  searchParams,
}: PageProps) {
  const [{ locale }, query] = await Promise.all([params, searchParams]);
  const storeLocations = await getActiveStoreLocations();
  const initialStoreId = query.storeId ? parseInt(query.storeId, 10) : null;

  return (
    <PageMessages locale={locale} namespaces={["Checkout"]}>
      <Checkout
        storeLocations={storeLocations}
        initialStoreId={Number.isNaN(initialStoreId) ? null : initialStoreId}
      />
    </PageMessages>
  );
}
