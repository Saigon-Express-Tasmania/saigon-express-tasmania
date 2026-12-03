import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import { buildNewsArticleNode } from "@/lib/json-ld/article";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import {
  NOINDEX_ROBOTS,
  buildPageMetadata,
  getSeoTranslations,
  toMetaDescription,
} from "@/lib/seo-metadata";
import { getBlogPostBySlug } from "@/lib/supabase/blog-posts";
import { toPublicBlogPostDetail } from "@/types";
import NewsItem from "@/views/NewsItem";

type PageProps = {
  params: Promise<{ slug: string; locale: string }>;
};

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { locale, slug } = await params;
  const [post, t] = await Promise.all([
    getBlogPostBySlug(slug),
    getSeoTranslations(locale),
  ]);

  if (!post) {
    return { title: t("newsItem.notFoundTitle"), robots: NOINDEX_ROBOTS };
  }

  return buildPageMetadata({
    locale,
    path: `/news/${post.slug}`,
    title: post.title,
    description: toMetaDescription(
      post.excerpt?.trim() ||
        t("newsItem.fallbackDescription", { title: post.title }),
    ),
    image: post.featuredImageUrl
      ? { url: post.featuredImageUrl, alt: post.title }
      : undefined,
    article: {
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt ?? post.publishedAt,
      tags: post.tags,
    },
  });
}

export default async function LocaleNewsItemPage({ params }: PageProps) {
  const { locale, slug } = await params;
  const post = await getBlogPostBySlug(slug);

  if (!post) {
    notFound();
  }

  const tCrumbs = await getTranslations({ locale, namespace: "Breadcrumbs" });
  const jsonLd = schemaGraph(
    buildNewsArticleNode(post, locale),
    // Mirrors the visible breadcrumb trail in views/NewsItem.tsx.
    buildBreadcrumbList(
      [
        { name: tCrumbs("home"), path: "/" },
        { name: tCrumbs("news"), path: "/news" },
        { name: post.title, path: `/news/${post.slug}` },
      ],
      locale,
    ),
  );

  return (
    <>
      <JsonLd data={jsonLd} />
      <NewsItem post={toPublicBlogPostDetail(post)} />
    </>
  );
}
