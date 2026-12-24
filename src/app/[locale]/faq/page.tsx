import { getMessages } from "next-intl/server";
import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import { buildFaqPageNode, type FaqCategoryMessages } from "@/lib/json-ld/faq";
import { SCHEMA_CONTEXT, schemaLanguage } from "@/lib/json-ld/shared";
import { absoluteUrl, staticPageMetadata } from "@/lib/seo-metadata";
import FAQ from "@/views/FAQ";

export const generateMetadata = staticPageMetadata("faq");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function LocaleFaqPage({ params }: PageProps) {
  const { locale } = await params;
  // Same source as the visible questions in views/FAQ.tsx.
  const messages = await getMessages({ locale });
  const categories = ((messages.FAQ as { faqCategories?: FaqCategoryMessages[] })
    ?.faqCategories ?? []) as FaqCategoryMessages[];
  const faqPage = buildFaqPageNode(
    categories,
    absoluteUrl("/faq", locale),
    schemaLanguage(locale),
  );

  return (
    <>
      <JsonLd data={faqPage ? { "@context": SCHEMA_CONTEXT, ...faqPage } : null} />
      <PageMessages locale={locale} namespaces={["FAQ"]}>
        <FAQ />
      </PageMessages>
    </>
  );
}
