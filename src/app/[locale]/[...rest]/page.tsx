import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getSeoTranslations } from "@/lib/seo-metadata";

type PageProps = {
  params: Promise<{ locale: string; rest: string[] }>;
};

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale } = await params;
  const t = await getSeoTranslations(locale);
  return { title: t("notFound.title") };
}

/**
 * Catches every URL no other route matches so it renders the localized
 * `not-found.tsx` (with a 404 status) inside the site layout.
 */
export default function CatchAllPage() {
  notFound();
}
