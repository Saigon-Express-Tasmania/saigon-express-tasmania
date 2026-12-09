import type { MetadataRoute } from "next";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/config/localize";
import { absoluteUrl, languageAlternates } from "@/lib/seo-metadata";
import { getSitemapPages, type SitemapPage } from "@/lib/sitemap-pages";

/** Regenerate hourly so new products, posts and categories appear without a deploy. */
export const revalidate = 3600;

/** One entry per locale, each listing every language version (hreflang). */
function toEntries({ path, query = "", lastModified, englishOnly }: SitemapPage): MetadataRoute.Sitemap {
  if (englishOnly) {
    return [{ url: absoluteUrl(path, DEFAULT_LOCALE, query), ...(lastModified ? { lastModified } : {}) }];
  }
  const languages = languageAlternates(path, query);

  return SUPPORTED_LOCALES.map((locale) => ({
    url: absoluteUrl(path, locale, query),
    ...(lastModified ? { lastModified } : {}),
    alternates: { languages },
  }));
}

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const pages = await getSitemapPages();
  return pages.flatMap(toEntries);
}
