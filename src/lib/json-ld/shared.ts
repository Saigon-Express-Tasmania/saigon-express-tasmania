import { LOGO_URL } from "@/lib/site-images";
import { CANONICAL_SITE_ORIGIN } from "@/lib/site-origin";
import { SEO_BRAND, absoluteUrl } from "@/lib/seo-metadata";

export const SCHEMA_CONTEXT = "https://schema.org";
export const ORG_ID = `${CANONICAL_SITE_ORIGIN}/#organization`;
export const WEBSITE_ID = `${CANONICAL_SITE_ORIGIN}/#website`;

const SCHEMA_LANGUAGES: Record<string, string> = {
  en: "en-AU",
  vi: "vi",
};

/** BCP 47 language tag for `inLanguage`. */
export function schemaLanguage(locale: string): string {
  return SCHEMA_LANGUAGES[locale] ?? SCHEMA_LANGUAGES.en;
}

/** Absolute URL of an image that may be site-relative or already absolute. */
export function absoluteImageUrl(url: string): string {
  return /^https?:\/\//i.test(url) ? url : `${CANONICAL_SITE_ORIGIN}${url}`;
}

/** Reference to the Organization node defined on the homepage. */
export const ORGANIZATION_REF = { "@id": ORG_ID } as const;

/** Compact publisher node for pages that do not include the full graph. */
export function publisherNode() {
  return {
    "@type": "Organization",
    "@id": ORG_ID,
    name: SEO_BRAND,
    url: `${CANONICAL_SITE_ORIGIN}/`,
    logo: {
      "@type": "ImageObject",
      url: absoluteImageUrl(LOGO_URL),
    },
  };
}

export type BreadcrumbItem = {
  name: string;
  /** Locale-less path, optionally with a query string. */
  path: string;
};

export function buildBreadcrumbList(items: BreadcrumbItem[], locale: string) {
  return {
    "@type": "BreadcrumbList",
    itemListElement: items.map((item, index) => {
      const [path, query] = item.path.split("?");
      return {
        "@type": "ListItem",
        position: index + 1,
        name: item.name,
        item: absoluteUrl(path || "/", locale, query ? `?${query}` : ""),
      };
    }),
  };
}

/**
 * The entries of a list page, each a link to its own page (which carries the
 * full Product, MenuItem or Article). `null` for an empty list.
 */
export function buildItemListNode(input: {
  /** Absolute URL of the list page, with its query string if it has one. */
  pageUrl: string;
  name: string;
  items: { name: string; url: string }[];
}) {
  if (input.items.length === 0) return null;

  return {
    "@type": "ItemList",
    "@id": `${input.pageUrl}#items`,
    name: input.name,
    numberOfItems: input.items.length,
    itemListElement: input.items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      name: item.name,
      url: item.url,
    })),
  };
}

/** Wrap one or more nodes in a single JSON-LD document. */
export function schemaGraph(...nodes: (object | null | undefined)[]) {
  return {
    "@context": SCHEMA_CONTEXT,
    "@graph": nodes.filter((node): node is object => node != null),
  };
}
