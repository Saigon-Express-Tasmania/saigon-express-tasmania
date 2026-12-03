import { absoluteUrl } from "@/lib/seo-metadata";
import type { BlogPost } from "@/types";
import { absoluteImageUrl, publisherNode } from "./shared";

/** schema.org `NewsArticle`. Article content is written in English only. */
export function buildNewsArticleNode(
  post: BlogPost & { tags?: string[] },
  locale: string,
) {
  const url = absoluteUrl(`/news/${post.slug}`, locale);
  const description = post.excerpt?.trim();

  return {
    "@type": "NewsArticle",
    "@id": `${url}#article`,
    headline: post.title,
    url,
    mainEntityOfPage: url,
    inLanguage: "en-AU",
    articleSection: post.category,
    ...(description ? { description } : {}),
    ...(post.featuredImageUrl
      ? { image: [absoluteImageUrl(post.featuredImageUrl)] }
      : {}),
    ...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
    ...(post.updatedAt || post.publishedAt
      ? { dateModified: post.updatedAt ?? post.publishedAt }
      : {}),
    ...(post.tags?.length ? { keywords: post.tags.join(", ") } : {}),
    author: publisherNode(),
    publisher: publisherNode(),
  };
}
