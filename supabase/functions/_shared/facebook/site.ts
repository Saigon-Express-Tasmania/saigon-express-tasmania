/**
 * The website's own pages, from its sitemap.xml: what a Facebook post may link to.
 * A port of fbposter/src/fbposter/core/shop.py _sitemap and _site_hosts. Keep the two in step.
 */

export const MAX_SITEMAP_BYTES = 5 * 1024 * 1024;

export function siteHosts(site: string): Set<string> {
  let host = "";
  try {
    host = new URL(site).hostname.toLowerCase();
  } catch {
    host = "";
  }
  const bare = host.replace(/^www\./, "");
  return new Set([bare, `www.${bare}`]);
}

function unescapeXml(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&amp;/g, "&");
}

/** Every <loc> address in a sitemap or sitemap index. */
export function sitemapLocations(xml: string): string[] {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((match) => unescapeXml(match[1]));
}

export function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex[\s>]/.test(xml);
}

/** The English pages a sitemap lists on our own hosts, as sorted paths such as /menu/pho-bo. */
export function sitemapPaths(xml: string, site: string): string[] {
  const hosts = siteHosts(site);
  const pages = new Set<string>();
  for (const address of sitemapLocations(xml)) {
    let url: URL;
    try {
      url = new URL(address);
    } catch {
      continue;
    }
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (hosts.has(url.hostname.toLowerCase()) && path !== "/vi" && !path.startsWith("/vi/")) pages.add(path);
  }
  return [...pages].sort();
}

/** The site's address from the settings value: https only, no path. */
export function siteOrigin(value: string | null | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}
