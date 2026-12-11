import type { MetadataRoute } from "next";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/config/localize";
import { absoluteUrl, languageAlternates } from "@/lib/seo-metadata";
import type { SitemapPage } from "@/lib/sitemap-pages";

/**
 * Next writes `<image:loc>` without escaping it, and photo URLs carry query
 * strings (`?w=1200&h=630` on Unsplash): escape them for XML.
 */
export function escapeSitemapUrl(url: string): string {
  return url
    .replace(/&(?!amp;|lt;|gt;|quot;|apos;)/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * The sitemap entries of one page: one per locale, each listing every language
 * version (hreflang), or a single English entry for English-only content.
 */
export function toSitemapEntries({
  path,
  query = "",
  lastModified,
  englishOnly,
  images,
}: SitemapPage): MetadataRoute.Sitemap {
  const imageEntries = images?.length
    ? { images: images.map(escapeSitemapUrl) }
    : {};

  if (englishOnly) {
    return [
      {
        url: absoluteUrl(path, DEFAULT_LOCALE, query),
        ...(lastModified ? { lastModified } : {}),
        ...imageEntries,
      },
    ];
  }
  const languages = languageAlternates(path, query);

  return SUPPORTED_LOCALES.map((locale) => ({
    url: absoluteUrl(path, locale, query),
    ...(lastModified ? { lastModified } : {}),
    alternates: { languages },
    ...imageEntries,
  }));
}
