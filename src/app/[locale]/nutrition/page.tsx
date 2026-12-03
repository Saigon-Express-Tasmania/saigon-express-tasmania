import { staticPageMetadata } from "@/lib/seo-metadata";
import NutritionInformationPage from "@/views/NutritionInformationPage";

export const generateMetadata = staticPageMetadata("nutrition");

export default async function LocaleNutritionPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  return <NutritionInformationPage locale={locale} />;
}