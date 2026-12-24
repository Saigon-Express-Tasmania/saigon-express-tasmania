import { getTranslations } from "next-intl/server";
import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import { buildBlogListNode } from "@/lib/json-ld/blog";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import { getStaticPageSeo, staticPageMetadata } from "@/lib/seo-metadata";
import { getBlogPosts } from "@/lib/supabase/blog-posts";
import News from "@/views/News";

export const generateMetadata = staticPageMetadata("news");

type PageProps = {
  params: Promise<{ locale: string }>;
};

export default async function LocaleNewsPage({ params }: PageProps) {
  const { locale } = await params;
  const [posts, seo, tCrumbs] = await Promise.all([
    getBlogPosts(),
    getStaticPageSeo("news", locale),
    getTranslations({ locale, namespace: "Breadcrumbs" }),
  ]);

  const jsonLd = schemaGraph(
    buildBlogListNode(posts, {
      name: seo.title,
      description: seo.description,
      locale,
    }),
    buildBreadcrumbList(
      [
        { name: tCrumbs("home"), path: "/" },
        { name: tCrumbs("news"), path: "/news" },
      ],
      locale,
    ),
  );

  return (
    <>
      <JsonLd data={jsonLd} />
      <PageMessages locale={locale} namespaces={["News"]}>
        <News posts={posts} />
      </PageMessages>
    </>
  );
}
