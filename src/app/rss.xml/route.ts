import { buildRssFeed } from "@/lib/rss";
import { getSeoTranslations } from "@/lib/seo-metadata";
import { getBlogPosts } from "@/lib/supabase/blog-posts";

/**
 * https://saigonexpress.com.au/rss.xml — the blog's newest posts, linked from
 * the `<head>` of /news and every article (`BLOG_FEED` in seo-metadata.ts).
 * Cached like the post list and cleared with it (the `blog-posts` tag). The
 * locale proxy skips paths with a dot, so this is never localised.
 */
export const dynamic = "force-static";
export const revalidate = 3600;

export async function GET() {
  const [posts, t] = await Promise.all([getBlogPosts(), getSeoTranslations("en")]);
  const xml = buildRssFeed(posts, { description: t("pages.news.description") });

  return new Response(xml, {
    headers: { "Content-Type": "application/rss+xml; charset=utf-8" },
  });
}
