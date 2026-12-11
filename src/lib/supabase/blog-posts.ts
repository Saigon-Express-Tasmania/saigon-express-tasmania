import { unstable_cache } from "next/cache";
import {
  BLOG_POST_DETAIL_REVALIDATE_SECONDS,
  CACHE_TAGS,
  SHORT_REVALIDATE_SECONDS,
} from "@/config";
import {
  mapBlogPostDetailRow,
  mapBlogPostRow,
  type BlogPost,
  type BlogPostDetailWithSecret,
} from "@/types";
import {
  fetchBlogPostBySlug,
  fetchBlogPostRows,
  fetchRelatedBlogPostRows,
} from "./server";

const CACHE_TAG = CACHE_TAGS.blogPosts;

async function loadBlogPosts(): Promise<BlogPost[]> {
  const rows = await fetchBlogPostRows();
  return rows.map(mapBlogPostRow);
}

/** Thrown inside the cache for a slug with no published post, so the miss is not stored. */
class BlogPostNotFound extends Error {
  override name = "BlogPostNotFound";
}

async function loadBlogPostBySlug(
  slug: string,
): Promise<BlogPostDetailWithSecret> {
  const row = await fetchBlogPostBySlug(slug);
  if (!row) {
    throw new BlogPostNotFound(slug);
  }

  const relatedRows = await fetchRelatedBlogPostRows(row.id);
  const post = mapBlogPostDetailRow(row);
  post.relatedPosts = relatedRows.map(mapBlogPostRow);
  return post;
}

/**
 * Published blog posts for the public site, cached for at least one hour.
 */
export const getBlogPosts = unstable_cache(loadBlogPosts, [CACHE_TAG], {
  revalidate: SHORT_REVALIDATE_SECONDS,
  tags: [CACHE_TAG],
});

const getCachedBlogPostBySlug = unstable_cache(
  loadBlogPostBySlug,
  [CACHE_TAG, "detail"],
  {
    revalidate: BLOG_POST_DETAIL_REVALIDATE_SECONDS,
    tags: [CACHE_TAG],
  },
);

/**
 * Single published blog post by slug, cached for one day. A slug with no
 * published post is looked up again on the next request rather than cached:
 * a scheduled post (RLS hides it until `published_at`) that was opened early
 * must show as soon as it goes live.
 */
export async function getBlogPostBySlug(
  slug: string,
): Promise<BlogPostDetailWithSecret | null> {
  try {
    return await getCachedBlogPostBySlug(slug);
  } catch (error) {
    if (
      error instanceof BlogPostNotFound ||
      (error instanceof Error && error.name === "BlogPostNotFound")
    ) {
      return null;
    }
    throw error;
  }
}
