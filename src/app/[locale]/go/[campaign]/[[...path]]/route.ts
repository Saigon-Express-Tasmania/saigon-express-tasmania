import { hasLocale } from "next-intl";
import { DEFAULT_LOCALE } from "@/config/localize";
import { routing } from "@/i18n/routing";
import { localizedPath } from "@/lib/seo-metadata";
import { getSitemapPages, type SitemapPage } from "@/lib/sitemap-pages";

/**
 * Short tracked links for Facebook captions:
 *
 *   /go/<campaign>                   → /?utm_source=facebook&utm_medium=social&utm_campaign=<campaign>
 *   /go/<campaign>/catering/622003   → /catering/<its slug>?utm_source=facebook&…
 *   /vi/go/<campaign>/menu/<slug>    → /vi/menu/<slug>?utm_source=facebook&…
 *
 * - Only pages in the sitemap can be reached, so a link can never lead off the
 *   site. The `Location` header is a path built from the sitemap's own entry,
 *   never copied from the request.
 * - An item's id or a slug it had before leads to its current page
 *   (`aliases` in src/lib/sitemap-pages.ts).
 * - A page that is gone (an item taken off the menu) leads to the nearest page
 *   above it that is in the sitemap (`/catering`), and in the end to the home
 *   page.
 * - Blog posts are English only, so they open in English from `/vi/go/…` too.
 * - `<campaign>`: letters, digits, `-` and `_`, at most 100 (the fbposter draft
 *   name, e.g. `auto-2026-12-10-spring-rolls-to-share`). Any other campaign
 *   still opens the page, tagged with the source and medium only. A link with
 *   a dot anywhere is a 404: `proxy.ts` treats it as a file and never routes it.
 * - A query string on the `/go/` link is ignored.
 */

export const dynamic = "force-dynamic";

const UTM_SOURCE = "facebook";
const UTM_MEDIUM = "social";
const CAMPAIGN_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

type RouteParams = {
  locale: string;
  campaign: string;
  path?: string[];
};

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/**
 * One spelling per path, ASCII only: each segment decoded, then encoded.
 * Sitemap paths are partly encoded (`menuItemDetailPath`), route params not.
 */
function pathKey(segments: string[]): string {
  const encoded = segments
    .filter(Boolean)
    .map((segment) => encodeURIComponent(safeDecode(segment) ?? segment));
  return `/${encoded.join("/")}`;
}

type ResolvedPage = { key: string; englishOnly: boolean };

/** The page the link names, or the nearest page above it in the sitemap. */
function resolvePage(segments: string[], pages: SitemapPage[]): ResolvedPage {
  // Category pages share their path with a query-less entry (`/menu`).
  const pathPages = pages.filter((page) => !page.query);
  const byKey = new Map<string, ResolvedPage>(
    pathPages.map((page) => {
      const key = pathKey(page.path.split("/"));
      return [key, { key, englishOnly: Boolean(page.englishOnly) }] as const;
    }),
  );
  // An item's id or a slug it had before (`/catering/31`, a renamed post)
  // leads to its page as it is now; a page's own path always wins.
  for (const page of pathPages) {
    const target = byKey.get(pathKey(page.path.split("/")));
    for (const alias of page.aliases ?? []) {
      const aliasKey = pathKey(alias.split("/"));
      if (target && !byKey.has(aliasKey)) byKey.set(aliasKey, target);
    }
  }

  for (let length = segments.length; length > 0; length -= 1) {
    const page = byKey.get(pathKey(segments.slice(0, length)));
    if (page) return page;
  }
  return { key: "/", englishOnly: false };
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<RouteParams> },
) {
  const { locale: rawLocale, campaign: rawCampaign, path = [] } = await params;
  const locale = hasLocale(routing.locales, rawLocale) ? rawLocale : DEFAULT_LOCALE;
  const campaign = safeDecode(rawCampaign);

  let page: ResolvedPage = { key: "/", englishOnly: false };
  try {
    page = resolvePage(path, await getSitemapPages());
  } catch (error) {
    // Catalogue unavailable: the home page is always there.
    console.error("[go] Could not load the sitemap pages:", error);
  }

  const tags = new URLSearchParams({ utm_source: UTM_SOURCE, utm_medium: UTM_MEDIUM });
  if (campaign && CAMPAIGN_PATTERN.test(campaign)) {
    tags.set("utm_campaign", campaign);
  }

  const target = localizedPath(page.key, page.englishOnly ? DEFAULT_LOCALE : locale);
  // A path on this site: one leading slash, never `//host` or `/\host`.
  const safeTarget = /^\/(?![/\\])/.test(target) ? target : "/";

  return new Response(null, {
    status: 302,
    headers: {
      Location: `${safeTarget}?${tags.toString()}`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
