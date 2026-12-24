import { absoluteUrl, croppedJpeg } from "@/lib/seo-metadata";
import type { BlogPost } from "@/types";
import { publisherNode } from "./shared";

/** Categories of evergreen posts (guides, recipes), as opposed to news and announcements. */
const EVERGREEN_CATEGORIES = new Set(["RECIPES", "FOOD GUIDE", "CATERING TIPS"]);

/** "FOOD GUIDE" / "News" → "Food Guide" / "News" (categories are stored in mixed case). */
export function articleSection(category: string | null | undefined): string | undefined {
  const text = String(category ?? "").trim();
  if (!text) return undefined;
  return text.toLowerCase().replace(/(^|[\s/-])\p{L}/gu, (c) => c.toUpperCase());
}

/**
 * When a post last changed, never earlier than its publication: a post
 * written ahead and scheduled was last edited before it went live, and a
 * "modified" date before the "published" date reads as an error.
 */
export function articleModifiedDate(
  publishedAt: string | null | undefined,
  updatedAt: string | null | undefined,
): string | null {
  if (!publishedAt || !updatedAt) return updatedAt ?? publishedAt ?? null;
  return Date.parse(updatedAt) > Date.parse(publishedAt)
    ? updatedAt
    : publishedAt;
}

/** Canonical URL of a post: always the English page (posts are written in English only). */
export function blogPostUrl(slug: string): string {
  return absoluteUrl(`/news/${slug}`, "en");
}

/**
 * The cover in the three shapes Google asks for (16:9, 4:3, 1:1), as JPEGs at
 * least 1200 px wide.
 */
export function articleImages(featuredImageUrl: string | null | undefined): string[] {
  if (!featuredImageUrl) return [];
  return [
    [1200, 675],
    [1200, 900],
    [1200, 1200],
  ].map(([w, h]) => croppedJpeg(featuredImageUrl, w, h).url);
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

/** Plain text of a post's HTML fragment: tags removed, entities decoded, spaces collapsed. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(br|\/p|\/li|\/h\d)\b[^>]*>/gi, " ")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, code: string) => {
      if (code[0] === "#") {
        const n = code[1].toLowerCase() === "x" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : entity;
      }
      return NAMED_ENTITIES[code.toLowerCase()] ?? entity;
    })
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * schema.org `BlogPosting` for guides and recipes, `NewsArticle` for news and
 * announcements. Article content is written in English only.
 */
export function buildBlogArticleNode(post: BlogPost & { tags?: string[]; content?: string }) {
  const url = blogPostUrl(post.slug);
  const description = post.excerpt?.trim();
  const images = articleImages(post.featuredImageUrl);
  const evergreen = EVERGREEN_CATEGORIES.has(String(post.category ?? "").trim().toUpperCase());
  const words = post.content ? htmlToText(post.content).split(" ").filter(Boolean).length : 0;

  return {
    "@type": evergreen ? "BlogPosting" : "NewsArticle",
    "@id": `${url}#article`,
    headline: post.title,
    url,
    mainEntityOfPage: url,
    inLanguage: "en-AU",
    ...(articleSection(post.category) ? { articleSection: articleSection(post.category) } : {}),
    ...(description ? { description } : {}),
    ...(images.length ? { image: images } : {}),
    ...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
    ...(post.updatedAt || post.publishedAt
      ? { dateModified: articleModifiedDate(post.publishedAt, post.updatedAt) }
      : {}),
    ...(post.tags?.length ? { keywords: post.tags.join(", ") } : {}),
    ...(words ? { wordCount: words } : {}),
    author: publisherNode(),
    publisher: publisherNode(),
  };
}
