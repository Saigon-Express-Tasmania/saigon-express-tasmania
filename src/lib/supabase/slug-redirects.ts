import { unstable_cache } from "next/cache";
import { CACHE_TAGS, ENV, SHORT_REVALIDATE_SECONDS } from "@/config";
import { cateringItemDetailPath } from "@/lib/catering-item-routes";
import { menuItemDetailPath } from "@/lib/menu-item-routes";
import { createServerSupabaseClient } from "./server";

/**
 * Old page addresses and where they moved: a blog post, menu item or catering
 * item whose slug changed keeps the old one in `previous_slugs` (a trigger
 * fills it, see supabase/migrations/20261211120000_seo_slugs_and_dates.sql).
 *
 * Keys are locale-less paths with the old slug as stored (`/news/old-slug`,
 * `/menu/old-slug`, `/catering/old-slug`); values are the current paths.
 */
export type SlugRedirects = Map<string, string>;

type RedirectPair = [from: string, to: string];

type PreviousSlugRow = {
  id?: number;
  product_type?: string;
  slug: string | null;
  previous_slugs: string[] | null;
};

function pairs(
  rows: PreviousSlugRow[],
  from: (slug: string, row: PreviousSlugRow) => string,
  to: (row: PreviousSlugRow) => string,
): RedirectPair[] {
  const result: RedirectPair[] = [];
  for (const row of rows) {
    if (!row.slug?.trim()) continue;
    for (const old of row.previous_slugs ?? []) {
      const trimmed = old?.trim();
      if (trimmed && trimmed !== row.slug.trim()) {
        result.push([from(trimmed, row), to(row)]);
      }
    }
  }
  return result;
}

async function loadSlugRedirectPairs(): Promise<RedirectPair[]> {
  const supabase = createServerSupabaseClient();
  let products = supabase
    .from("products")
    .select("id, product_type, slug, previous_slugs")
    .in("product_type", ["alacarte", "catering"])
    .neq("previous_slugs", "{}");
  if (!ENV.useUnpublishedProducts) products = products.eq("is_published", true);

  const [postsResult, productsResult] = await Promise.all([
    // RLS: published posts only.
    supabase
      .from("blog_posts")
      .select("slug, previous_slugs")
      .neq("previous_slugs", "{}"),
    products,
  ]);
  // Thrown (not returned) so a failure is not cached.
  if (postsResult.error) {
    throw new Error(`blog_posts previous_slugs: ${postsResult.error.message}`);
  }
  if (productsResult.error) {
    throw new Error(`products previous_slugs: ${productsResult.error.message}`);
  }

  const productRows = (productsResult.data ?? []) as PreviousSlugRow[];
  const menuRows = productRows.filter((row) => row.product_type === "alacarte");
  const cateringRows = productRows.filter((row) => row.product_type === "catering");

  return [
    ...pairs(
      (postsResult.data ?? []) as PreviousSlugRow[],
      (old) => `/news/${old}`,
      (row) => `/news/${row.slug!.trim()}`,
    ),
    ...pairs(
      menuRows,
      (old) => `/menu/${old}`,
      (row) => menuItemDetailPath({ id: Number(row.id), slug: row.slug ?? "" }),
    ),
    ...pairs(
      cateringRows,
      (old) => `/catering/${old}`,
      (row) => cateringItemDetailPath({ id: Number(row.id), slug: row.slug }),
    ),
  ];
}

const getCachedSlugRedirectPairs = unstable_cache(
  loadSlugRedirectPairs,
  ["slug-redirects", ENV.useUnpublishedProducts ? "include-unpublished" : "published-only"],
  {
    revalidate: SHORT_REVALIDATE_SECONDS,
    tags: [CACHE_TAGS.blogPosts, CACHE_TAGS.menu, CACHE_TAGS.cateringPacks],
  },
);

/**
 * Every old address and its current one. Empty (never an error) when the
 * lookup fails, so a missing redirect can only ever show the 404 page.
 */
export async function getSlugRedirects(): Promise<SlugRedirects> {
  try {
    return new Map(await getCachedSlugRedirectPairs());
  } catch (error) {
    // One line: before migration 20261211120000 is pushed this fails on every sitemap request.
    console.error(
      "[slug-redirects] Could not load old page addresses:",
      error instanceof Error ? error.message : error,
    );
    return new Map();
  }
}

/** The current locale-less path for an old one (`/news/old-slug`), if it moved. */
export async function findSlugRedirect(oldPath: string): Promise<string | null> {
  return (await getSlugRedirects()).get(oldPath) ?? null;
}
