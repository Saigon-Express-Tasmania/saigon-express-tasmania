import { articleSection, blogPostUrl } from "@/lib/json-ld/article";
import { absoluteImageUrl } from "@/lib/json-ld/shared";
import { BLOG_FEED, SEO_BRAND, absoluteUrl, croppedJpeg } from "@/lib/seo-metadata";
import { LOGO_URL } from "@/lib/site-images";
import { CANONICAL_SITE_ORIGIN } from "@/lib/site-origin";
import type { BlogPost } from "@/types";

/** How many of the newest posts the feed lists. */
export const RSS_ITEM_LIMIT = 50;

export function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** RFC 822 date as RSS wants it ("Fri, 11 Dec 2026 07:31:11 GMT"); null for a missing or bad date. */
export function rssDate(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date.toUTCString();
}

function tag(name: string, value: string | null | undefined): string {
  return value ? `<${name}>${escapeXml(value)}</${name}>` : "";
}

function itemXml(post: BlogPost): string {
  const url = blogPostUrl(post.slug);
  const cover = post.featuredImageUrl
    ? croppedJpeg(post.featuredImageUrl, 1200, 675, post.title)
    : null;
  const media = cover
    ? `<media:content url="${escapeXml(cover.url)}" medium="image"${
        cover.type ? ` type="${escapeXml(cover.type)}"` : ""
      }${cover.width ? ` width="${cover.width}"` : ""}${
        cover.height ? ` height="${cover.height}"` : ""
      } />`
    : "";

  return [
    "<item>",
    tag("title", post.title),
    tag("link", url),
    `<guid isPermaLink="true">${escapeXml(url)}</guid>`,
    tag("pubDate", rssDate(post.publishedAt)),
    // The excerpt only, not the article: the feed announces posts, it doesn't republish them.
    tag("description", post.excerpt?.trim()),
    tag("category", articleSection(post.category)),
    media,
    "</item>",
  ]
    .filter(Boolean)
    .join("\n");
}

export type RssFeedOptions = {
  /** The channel's description (the /news page's meta description). */
  description: string;
};

/**
 * RSS 2.0 of the newest published posts (`posts` as `getBlogPosts()` returns
 * them, newest first). Links are the canonical English article URLs.
 */
export function buildRssFeed(posts: BlogPost[], { description }: RssFeedOptions): string {
  const items = posts.slice(0, RSS_ITEM_LIMIT);
  const newest = items
    .map((post) => post.updatedAt ?? post.publishedAt)
    .filter((value): value is string => Boolean(value))
    .sort()
    .pop();
  const newsUrl = absoluteUrl("/news", "en");

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">',
    "<channel>",
    tag("title", BLOG_FEED.title),
    tag("link", newsUrl),
    tag("description", description),
    "<language>en-AU</language>",
    tag("copyright", `© ${SEO_BRAND}`),
    tag("lastBuildDate", rssDate(newest)),
    `<atom:link href="${escapeXml(`${CANONICAL_SITE_ORIGIN}${BLOG_FEED.path}`)}" rel="self" type="application/rss+xml" />`,
    "<image>",
    tag("url", absoluteImageUrl(LOGO_URL)),
    tag("title", BLOG_FEED.title),
    tag("link", newsUrl),
    "</image>",
    ...items.map(itemXml),
    "</channel>",
    "</rss>",
    "",
  ]
    .filter(Boolean)
    .join("\n");
}
