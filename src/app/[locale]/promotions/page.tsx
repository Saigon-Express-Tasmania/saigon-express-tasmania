import PageMessages from "@/components/PageMessages";
import Promotions from "@/views/Promotions";
import { getPromotions } from "@/lib/supabase/promotions";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("promotions");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function LocalePromotionsPage({ params }: PageProps) {
  const [{ locale }, promotions] = await Promise.all([params, getPromotions()]);
  return (
    <PageMessages locale={locale} namespaces={["Promotions"]}>
      <Promotions promotions={promotions} />
    </PageMessages>
  );
}

