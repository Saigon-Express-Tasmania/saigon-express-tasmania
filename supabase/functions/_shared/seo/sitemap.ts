/**
 * The website's own pages, from its sitemap.xml: what internal links in a blog post may point to.
 * Runtime-neutral (browser, Deno, Node).
 */

/**
 * English page paths in a sitemap ("/", "/menu/beef-pho", "/stores/north-hobart"), without the
 * Vietnamese copies (/vi/...), sorted and unique.
 */
export function sitemapPaths(xml: string): string[] {
  const paths = new Set<string>();
  for (const [, raw] of xml.matchAll(/<loc>\s*([^<\s]+)\s*<\/loc>/g)) {
    let url: URL;
    try {
      url = new URL(raw.replace(/&amp;/g, "&"));
    } catch {
      continue;
    }
    const path = decodeURIComponent(url.pathname).replace(/\/+$/, "") || "/";
    if (path === "/vi" || path.startsWith("/vi/")) continue;
    paths.add(path + url.search);
  }
  return [...paths].sort();
}

/** Fetches and parses `${siteUrl}/sitemap.xml`. */
export async function fetchSitemapPaths(siteUrl: string, fetchImpl: typeof fetch = fetch): Promise<string[]> {
  const url = `${siteUrl.replace(/\/+$/, "")}/sitemap.xml`;
  const response = await fetchImpl(url, {
    headers: { "User-Agent": "saigon-express-blog/1.0", Accept: "application/xml,text/xml" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return sitemapPaths(await response.text());
}
