import type { Metadata } from "next";
import { Suspense } from "react";
import { getSeoTranslations } from "@/lib/seo-metadata";
import OrderTrackingFront from "@/views/OrderTrackingFront";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = await getSeoTranslations(locale);
  return {
    title: t("orderTracking.title"),
    description: t("orderTracking.description"),
  };
}

export default function LocaleOrderTrackingPage() {
  return (
    <Suspense fallback={null}>
      <OrderTrackingFront />
    </Suspense>
  );
}
