import Promotions from "@/views/Promotions";
import { getPromotions } from "@/lib/supabase/promotions";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("promotions");

export default async function LocalePromotionsPage() {
  const promotions = await getPromotions();
  return <Promotions promotions={promotions} />;
}

