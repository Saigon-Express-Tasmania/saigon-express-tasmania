import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import { buildServiceNode } from "@/lib/json-ld/services";
import { schemaGraph } from "@/lib/json-ld/shared";
import { getStaticPageSeo, staticPageMetadata } from "@/lib/seo-metadata";
import { getWholesaleProducts } from "@/lib/supabase/wholesale-products";
import { getWholesaleTiers } from "@/lib/supabase/wholesale-tiers";
import Wholesale from "@/views/Wholesale";

export const generateMetadata = staticPageMetadata("wholesale");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function WholesaleLocalePage({ params }: PageProps) {
  const { locale } = await params;
  const [products, pricingTiers, seo] = await Promise.all([
    getWholesaleProducts(),
    getWholesaleTiers(),
    getStaticPageSeo("wholesale", locale),
  ]);

  const jsonLd = schemaGraph(
    buildServiceNode({
      path: "/wholesale",
      locale,
      name: `Saigon Express Wholesale — ${seo.title}`,
      serviceType: "Food wholesale",
      description: seo.description,
      audience: "Cafés, restaurants, caterers and food retailers",
    }),
  );

  return (
    <>
      <JsonLd data={jsonLd} />
      <PageMessages locale={locale} namespaces={["Wholesale"]}>
        <Wholesale products={products} pricingTiers={pricingTiers} />
      </PageMessages>
    </>
  );
}
