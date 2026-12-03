import { Suspense } from "react";
import WholesaleInventoryHydration from "@/components/WholesaleInventoryHydration";
import WholesaleOrders from "@/views/WholesaleOrders";
import { NOINDEX_METADATA } from "@/lib/seo-metadata";
import { loadWholesalePageData } from "@/lib/wholesale-page";

export const metadata = NOINDEX_METADATA;

export default async function LocaleWholesaleOrdersPage() {
  const { products, inventory } = await loadWholesalePageData();
  return (
    <>
      <WholesaleInventoryHydration inventory={inventory} />
      <Suspense fallback={null}>
        <WholesaleOrders products={products} />
      </Suspense>
    </>
  );
}
