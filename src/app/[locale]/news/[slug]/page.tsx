import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { notFound } from "next/navigation";
import JsonLd from "@/components/JsonLd";
import PageMessages from "@/components/PageMessages";
import { permanentRedirect } from "@/i18n/navigation";
import { safeDecodeSegment } from "@/lib/route-segment";
import {
  articleModifiedDate,
  articleSection,
  buildBlogArticleNode,
} from "@/lib/json-ld/article";
import { buildRecipeNode } from "@/lib/json-ld/recipe";
import { buildBreadcrumbList, schemaGraph } from "@/lib/json-ld/shared";
import {
  BLOG_FEED,
  NOINDEX_ROBOTS,
  buildPageMetadata,
  croppedJpeg,
  getSeoTranslations,
  toMetaDescription,
} from "@/lib/seo-metadata";
import { getBlogPostBySlug, getBlogPosts } from "@/lib/supabase/blog-posts";
import { findSlugRedirect } from "@/lib/supabase/slug-redirects";
import { toPublicBlogPostDetail } from "@/types";
import NewsItem from "@/views/NewsItem";

type PageProps = {
  params: Promise<{ slug: string; locale: string }>;
};

/**
 * Prerender every published post, in both languages; posts published later
 * render on their first request. Pages are then served from the cache and
 * refreshed when the `blog-posts` tag is revalidated. (Returning `[]` for `vi`
 * to build only the English copies made Next 16 prerender none at all.)
 */
export async function generateStaticParams() {
  const posts = await getBlogPosts();
  return posts.map((post) => ({ slug: post.slug }));
}

/**
 * At most 15 minutes: a scheduled post opened before its time is a cached 404
 * until then (nothing revalidates the cache when it goes live).
 */
export const revalidate = 900;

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
      modifiedTime: articleModifiedDate(post.publishedAt, post.updatedAt),
      section: articleSection(post.category),
      tags: post.tags,
    },
    feed: BLOG_FEED,
  });
}

export default async function LocaleNewsItemPage({ params }: PageProps) {
  const { locale, slug } = await params;
  const post = await getBlogPostBySlug(slug);

  if (!post) {
    // A post whose slug changed: its old address moves permanently.
    const moved = await findSlugRedirect(`/news/${safeDecodeSegment(slug)}`);
    if (moved) permanentRedirect({ href: moved, locale });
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
      <PageMessages locale={locale} namespaces={["News"]}>
        <NewsItem post={toPublicBlogPostDetail(post)} />
      </PageMessages>
    </>
  );
}
