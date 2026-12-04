import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import { articleSection, buildBlogArticleNode } from "@/lib/json-ld/article";
import { buildRecipeNode } from "@/lib/json-ld/recipe";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import {
  NOINDEX_ROBOTS,
  buildPageMetadata,
  croppedJpeg,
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
    // Posts are written in English only: /vi/news/… shows the same article.
    contentLocale: "en",
    path: `/news/${post.slug}`,
    title: post.title,
    description: toMetaDescription(
      post.excerpt?.trim() ||
        t("newsItem.fallbackDescription", { title: post.title }),
    ),
    // Facebook, Instagram and Messenger previews: a 1200×630 JPEG whatever the cover's format and shape.
    image: post.featuredImageUrl
      ? croppedJpeg(post.featuredImageUrl, 1200, 630, post.title)
      : undefined,
    article: {
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt ?? post.publishedAt,
      section: articleSection(post.category),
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
    buildBlogArticleNode(post),
    // Recipe posts (an Ingredients list and a Method): eligible for Google's recipe results.
    buildRecipeNode(post),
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
