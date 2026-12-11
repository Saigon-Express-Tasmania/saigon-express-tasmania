import type { MetadataRoute } from "next";
import { toSitemapEntries } from "@/lib/sitemap-entries";
import { getSitemapPages } from "@/lib/sitemap-pages";

/** Regenerate hourly so new products, posts and categories appear without a deploy. */
export const revalidate = 3600;

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = await getSitemapPages();
  return pages.flatMap(toSitemapEntries);
}
