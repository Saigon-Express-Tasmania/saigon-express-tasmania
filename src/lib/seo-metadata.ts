import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/config/localize";
import { CANONICAL_SITE_ORIGIN, SITE_DOMAIN } from "@/lib/site-origin";

export const SEO_BRAND = "Saigon Express Tasmania";
export const SEO_SITE_NAME = "Saigon Express";
export const SEO_TITLE_TEMPLATE = `%s | ${SEO_BRAND}`;
export const SEO_CONTACT_EMAIL = "info@saigonexpress.com.au";
export const SEO_CONTACT_PHONE = "0416036016";

export type SeoLocale = (typeof SUPPORTED_LOCALES)[number];

const OG_LOCALES: Record<SeoLocale, string> = {
  en: "en_AU",
  vi: "vi_VN",
};

export type SeoImage = {
  url: string;
  alt?: string;
  type?: string;
  width?: number;
  height?: number;
};

/** 1200×630 share images in `public/og` (built by `scripts/build-og-images.mjs`). */
function shareImage(name: string, alt: string): SeoImage {
  return {
    url: `/og/${name}.jpg`,
    alt,
    type: "image/jpeg",
    width: 1200,
    height: 630,
  };
}

// Hosts the Netlify Image CDN may fetch from. The Netlify Next.js adapter allows exactly
// `images.remotePatterns` in next.config.ts: keep the two in sync.
const IMAGE_CDN_REMOTES: { host: RegExp; path?: RegExp }[] = [
  { host: /^cdn\.saigonexpress\.com\.au$/ },
  { host: /^cdn\.saigonexpresstasmania\.com\.au$/ },
  { host: /^d2xsxph8kpxj0f\.cloudfront\.net$/ },
  { host: /(^|\.)supabase\.co$/, path: /^\/storage\/v1\/object\/public\// },
  {
    host: /^(saigonexpress\.com\.au|saigonexpresstasmania\.com)$/,
    path: /^\/manus-storage\//,
  },
];

/**
 * A JPEG crop of a content image at an exact size, for share cards and
 * structured data. Blog covers are stored as WebP, PNG or JPEG at any size and
 * shape, while Facebook's large link preview wants a JPEG or PNG of 1200×630
 * (1.91:1), and some apps don't show WebP at all.
 *
 * Images on our hosts go through the Netlify Image CDN (the site is hosted on
 * Netlify); hotlinked Unsplash photos use Unsplash's own image parameters. An
 * image on any other host is returned unchanged, without a size.
 */
export function croppedJpeg(
  src: string,
  width: number,
  height: number,
  alt?: string,
): SeoImage {
  const absolute = /^https?:\/\//i.test(src)
    ? src
    : `${CANONICAL_SITE_ORIGIN}${src.startsWith("/") ? "" : "/"}${src}`;
  let url: URL;
  try {
    url = new URL(absolute);
  } catch {
    return { url: src, alt };
  }
  const sized = { alt, type: "image/jpeg", width, height };

  if (url.hostname === "images.unsplash.com") {
    url.searchParams.delete("auto");
    url.searchParams.set("w", String(width));
    url.searchParams.set("h", String(height));
    url.searchParams.set("fit", "crop");
    url.searchParams.set("crop", "entropy");
    url.searchParams.set("fm", "jpg");
    url.searchParams.set("q", "80");
    return { url: url.toString(), ...sized };
  }

  const isRemote = IMAGE_CDN_REMOTES.some(
    (r) => r.host.test(url.hostname) && (!r.path || r.path.test(url.pathname)),
  );
  const isSiteFile = url.hostname.replace(/^www\./, "") === SITE_DOMAIN;
  // The CDN needs allowed remotes as full URLs and the site's own static files as paths.
  const source = isRemote
    ? url.toString()
    : isSiteFile
      ? `${url.pathname}${url.search}`
      : null;
  if (!source) return { url: absolute, alt };

  const params = new URLSearchParams({
    url: source,
    w: String(width),
    h: String(height),
    fit: "cover",
    fm: "jpg",
    q: "80",
  });
  return { url: `${CANONICAL_SITE_ORIGIN}/.netlify/images?${params}`, ...sized };
}

export const OG_IMAGES = {
  home: shareImage(
    "home",
    "Authentic Vietnamese street food at Saigon Express Tasmania",
  ),
  menu: shareImage(
    "menu",
    "Order Vietnamese food online from Saigon Express Tasmania",
  ),
  catering: shareImage(
    "catering",
    "Saigon Express Vietnamese event catering in Tasmania",
  ),
  wholesale: shareImage(
    "wholesale",
    "Saigon Express wholesale Vietnamese food products for Tasmania businesses",
  ),
  franchise: shareImage(
    "franchise",
    "Saigon Express restaurant franchise opportunities in Tasmania",
  ),
} as const satisfies Record<string, SeoImage>;

/** A feed `<link rel="alternate">` for the page's `<head>`. */
export type SeoFeed = {
  /** Site-relative path, e.g. `/rss.xml`. */
  path: string;
  title: string;
};

/** The blog's RSS feed (`src/app/rss.xml/route.ts`), linked from `/news` and every article. */
export const BLOG_FEED: SeoFeed = {
  path: "/rss.xml",
  title: `${SEO_BRAND} — News & Recipes`,
};

/**
 * Indexable static pages. `key` is the entry under `Metadata.pages` in
 * `messages/{locale}.json` holding the page's `title` and `description`.
 */
const STATIC_PAGES = {
  home: { path: "/", image: OG_IMAGES.home },
  menu: { path: "/menu", image: OG_IMAGES.menu },
  catering: { path: "/catering", image: OG_IMAGES.catering },
  wholesale: { path: "/wholesale", image: OG_IMAGES.wholesale },
  wholesaleShop: { path: "/wholesale/landing-shop", image: OG_IMAGES.wholesale },
  franchise: { path: "/franchise", image: OG_IMAGES.franchise },
  careers: { path: "/careers", image: OG_IMAGES.home },
  contact: { path: "/contact", image: OG_IMAGES.home },
  faq: { path: "/faq", image: OG_IMAGES.home },
  getTheApp: { path: "/get-the-app", image: OG_IMAGES.home },
  news: { path: "/news", image: OG_IMAGES.home, feed: BLOG_FEED },
  nutrition: { path: "/nutrition", image: OG_IMAGES.menu },
  ourStory: { path: "/our-story", image: OG_IMAGES.home },
  privacyPolicy: { path: "/privacy-policy", image: OG_IMAGES.home },
  promotions: { path: "/promotions", image: OG_IMAGES.menu },
  stores: { path: "/stores", image: OG_IMAGES.home },
  termsOfService: { path: "/terms-of-service", image: OG_IMAGES.home },
} as const satisfies Record<
  string,
  { path: string; image: SeoImage; feed?: SeoFeed }
>;

export type StaticSeoPageKey = keyof typeof STATIC_PAGES;

export function toSeoLocale(locale: string): SeoLocale {
  return (SUPPORTED_LOCALES as readonly string[]).includes(locale)
    ? (locale as SeoLocale)
    : DEFAULT_LOCALE;
}

/** `/menu` → `/menu` (en) or `/vi/menu` (vi); `/` → `/` or `/vi`. */
export function localizedPath(path: string, locale: string): string {
  const normalized = path === "/" ? "" : path;
  if (locale === DEFAULT_LOCALE) {
    return normalized || "/";
  }
  return `/${locale}${normalized}`;
}

/** Absolute canonical URL for a locale-less path (plus optional `?query`). */
export function absoluteUrl(path: string, locale: string, query = ""): string {
  const localized = localizedPath(path, locale);
  return `${CANONICAL_SITE_ORIGIN}${localized === "/" ? "" : localized}${query}`;
}

/** hreflang map for a locale-less path: every locale plus `x-default`. */
export function languageAlternates(
  path: string,
  query = "",
): Record<string, string> {
  const languages: Record<string, string> = {};
  for (const locale of SUPPORTED_LOCALES) {
    languages[locale] = absoluteUrl(path, locale, query);
  }
  languages["x-default"] = absoluteUrl(path, DEFAULT_LOCALE, query);
  return languages;
}

/** Collapse whitespace and trim a data-driven description to snippet length. */
export function toMetaDescription(text: string, maxLength = 160): string {
  const collapsed = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (collapsed.length <= maxLength) return collapsed;
  const cut = collapsed.slice(0, maxLength - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > maxLength * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * A data-driven description, extended with a keyword-led call to action when
 * the two fit a search snippet together. Product descriptions are often one
 * short line ("Grilled pork, pickles, coriander"), which says nothing about
 * where to order it.
 */
export function withDescriptionSuffix(
  description: string,
  suffix: string,
  maxLength = 160,
): string {
  const base = toMetaDescription(description, maxLength);
  if (!base || !suffix) return base;
  const sentence = /[.!?…]$/.test(base) ? base : `${base}.`;
  const combined = `${sentence} ${suffix}`;
  return combined.length <= maxLength ? combined : base;
}

/** "Bánh Mì" / "Chef's Suggestions" → "banh-mi" / "chef-s-suggestions". */
export function seoSlug(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** ISO 3166-2 region and default place for the `geo.*` meta tags (read by Bing). */
const GEO_REGION = "AU-TAS";
const GEO_DEFAULT_PLACE = "Hobart, Tasmania";

export type SeoGeo = {
  /** Suburb or town, e.g. "Sandy Bay". */
  placename: string;
  lat?: string | number | null;
  lng?: string | number | null;
};

/** `geo.region` / `geo.placename` (+ `geo.position` and `ICBM` for one place). */
function geoMetaTags(geo?: SeoGeo): Record<string, string> {
  const tags: Record<string, string> = {
    "geo.region": GEO_REGION,
    "geo.placename": geo?.placename
      ? `${geo.placename}, Tasmania`
      : GEO_DEFAULT_PLACE,
  };
  const lat = Number(geo?.lat);
  const lng = Number(geo?.lng);
  if (
    geo?.lat != null &&
    geo?.lng != null &&
    Number.isFinite(lat) &&
    Number.isFinite(lng)
  ) {
    tags["geo.position"] = `${lat};${lng}`;
    tags.ICBM = `${lat}, ${lng}`;
  }
  return tags;
}

export const NOINDEX_ROBOTS: NonNullable<Metadata["robots"]> = {
  index: false,
  follow: false,
  googleBot: { index: false, follow: false },
};

/** For layouts of private areas (member portal, checkout, order tracking). */
export const NOINDEX_METADATA: Metadata = { robots: NOINDEX_ROBOTS };

export type PageMetadataInput = {
  locale: string;
  /** Locale-less path, e.g. `/menu/pho-bo`. */
  path: string;
  /** Page title without the brand; the layout template appends it. */
  title: string;
  description: string;
  image?: SeoImage;
  /** Canonical query string including `?`, e.g. `?category=pho`. */
  query?: string;
  /** Use `title` as the full `<title>` (homepage). */
  absoluteTitle?: boolean;
  /** `noindex, follow` — for thin variants such as search results. */
  noindex?: boolean;
  /** Location of the page's subject (a store page); defaults to Hobart. */
  geo?: SeoGeo;
  /**
   * The page's main content exists in this language only (blog posts are
   * written in English). Every locale's copy of the page then gives that
   * language's URL as canonical and og:url, and claims no translations.
   */
  contentLocale?: SeoLocale;
  article?: {
    publishedTime?: string | null;
    modifiedTime?: string | null;
    section?: string;
    tags?: string[];
  };
  /** An RSS feed to advertise in `<head>` (the blog). */
  feed?: SeoFeed;
};

/**
 * Complete per-page metadata. Next merges metadata shallowly, so `alternates`,
 * `openGraph` and `twitter` are always returned whole — a page that set only a
 * title would otherwise inherit another page's canonical and share tags.
 */
export function buildPageMetadata(input: PageMetadataInput): Metadata {
  const locale = toSeoLocale(input.contentLocale ?? input.locale);
  const singleLanguage = input.contentLocale != null;
  const query = input.query ?? "";
  const url = absoluteUrl(input.path, locale, query);
  const fullTitle = input.absoluteTitle
    ? input.title
    : `${input.title} | ${SEO_BRAND}`;
  const image = input.image ?? OG_IMAGES.home;
  const images = [
    {
      url: image.url,
      alt: image.alt ?? input.title,
      ...(image.type ? { type: image.type } : {}),
      ...(image.width ? { width: image.width } : {}),
      ...(image.height ? { height: image.height } : {}),
    },
  ];

  const sharedOpenGraph = {
    title: fullTitle,
    description: input.description,
    url,
    siteName: SEO_BRAND,
    locale: OG_LOCALES[locale],
    alternateLocale: singleLanguage
      ? []
      : SUPPORTED_LOCALES.filter((l) => l !== locale).map((l) => OG_LOCALES[l]),
    images,
  };

  const feedTypes = input.feed
    ? {
        types: {
          "application/rss+xml": [
            { url: `${CANONICAL_SITE_ORIGIN}${input.feed.path}`, title: input.feed.title },
          ],
        },
      }
    : {};

  return {
    title: input.absoluteTitle ? { absolute: input.title } : input.title,
    description: input.description,
    alternates: singleLanguage
      ? { canonical: url, ...feedTypes }
      : {
          canonical: url,
          languages: languageAlternates(input.path, query),
          ...feedTypes,
        },
    openGraph: input.article
      ? {
          ...sharedOpenGraph,
          type: "article",
          ...(input.article.publishedTime
            ? { publishedTime: input.article.publishedTime }
            : {}),
          ...(input.article.modifiedTime
            ? { modifiedTime: input.article.modifiedTime }
            : {}),
          ...(input.article.section ? { section: input.article.section } : {}),
          ...(input.article.tags?.length ? { tags: input.article.tags } : {}),
        }
      : { ...sharedOpenGraph, type: "website" },
    twitter: {
      card: "summary_large_image",
      title: fullTitle,
      description: input.description,
      images: images.map(({ url: imageUrl, alt }) => ({ url: imageUrl, alt })),
    },
    // `other` is replaced, not merged, by a page that sets it: always whole.
    other: geoMetaTags(input.geo),
    ...(input.noindex
      ? { robots: { index: false, follow: true } }
      : {}),
  };
}

/** Translator for the `Metadata` namespace in `messages/{locale}.json`. */
export function getSeoTranslations(locale: string) {
  return getTranslations({ locale: toSeoLocale(locale), namespace: "Metadata" });
}

/**
 * Site-wide defaults for the root (locale) layout. Deliberately has no
 * `alternates` and no `openGraph.url`: those must come from each page.
 */
export async function siteMetadata(locale: string): Promise<Metadata> {
  const seoLocale = toSeoLocale(locale);
  const t = await getSeoTranslations(seoLocale);
  const googleVerification =
    process.env.NEXT_PUBLIC_GOOGLE_SITE_VERIFICATION?.trim();
  const bingVerification = process.env.NEXT_PUBLIC_BING_SITE_VERIFICATION?.trim();
  // Meta Business settings → Brand safety → Domains. A verified domain is
  // needed to run Meta ads that optimise for on-site events.
  const facebookVerification =
    process.env.NEXT_PUBLIC_FACEBOOK_DOMAIN_VERIFICATION?.trim();
  const facebookAppId = process.env.NEXT_PUBLIC_FACEBOOK_APP_ID?.trim();
  const verificationOther = {
    ...(bingVerification ? { "msvalidate.01": bingVerification } : {}),
    ...(facebookVerification
      ? { "facebook-domain-verification": facebookVerification }
      : {}),
  };
  const hasVerificationOther = Object.keys(verificationOther).length > 0;

  return {
    metadataBase: new URL(CANONICAL_SITE_ORIGIN),
    referrer: "strict-origin-when-cross-origin",
    title: {
      default: t("pages.home.title"),
      template: SEO_TITLE_TEMPLATE,
    },
    description: t("pages.home.description"),
    applicationName: SEO_SITE_NAME,
    creator: SEO_BRAND,
    publisher: SEO_BRAND,
    robots: {
      index: true,
      follow: true,
      googleBot: {
        index: true,
        follow: true,
        "max-image-preview": "large",
        "max-snippet": -1,
      },
    },
    openGraph: {
      type: "website",
      siteName: SEO_BRAND,
      locale: OG_LOCALES[seoLocale],
      images: [OG_IMAGES.home],
    },
    twitter: { card: "summary_large_image" },
    category: "restaurant",
    // Phone numbers are already `tel:` links; stop iOS re-linking other digits.
    formatDetection: { telephone: false },
    other: geoMetaTags(),
    ...(facebookAppId ? { facebook: { appId: facebookAppId } } : {}),
    ...(googleVerification || hasVerificationOther
      ? {
          verification: {
            ...(googleVerification ? { google: googleVerification } : {}),
            ...(hasVerificationOther ? { other: verificationOther } : {}),
          },
        }
      : {}),
  };
}

type LocaleParams = { params: Promise<{ locale: string }> };

/** Path, share image and translated title/description of a static page. */
export async function getStaticPageSeo(key: StaticSeoPageKey, locale: string) {
  const page = STATIC_PAGES[key];
  const t = await getSeoTranslations(locale);

  return {
    path: page.path as string,
    image: page.image as SeoImage,
    feed: "feed" in page ? (page.feed as SeoFeed) : undefined,
    title: t(`pages.${key}.title`),
    description: t(`pages.${key}.description`),
  };
}

/** Metadata for one of the indexable static pages, in the request locale. */
export async function staticPageMetadataFor(
  key: StaticSeoPageKey,
  locale: string,
): Promise<Metadata> {
  const page = await getStaticPageSeo(key, locale);

  return buildPageMetadata({
    locale,
    ...page,
    absoluteTitle: key === "home",
  });
}

/**
 * `export const generateMetadata = staticPageMetadata("faq");`
 */
export function staticPageMetadata(key: StaticSeoPageKey) {
  return async function generateMetadata({
    params,
  }: LocaleParams): Promise<Metadata> {
    const { locale } = await params;
    return staticPageMetadataFor(key, locale);
  };
}
