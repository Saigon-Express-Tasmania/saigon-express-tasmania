import { blogPostUrl } from "@/lib/json-ld/article";
import { absoluteUrl } from "@/lib/seo-metadata";
import { CANONICAL_SITE_ORIGIN, SITE_DOMAIN } from "@/lib/site-origin";

/**
 * IndexNow (https://www.indexnow.org): tells Bing, Yandex, Seznam and others that
 * pages changed, so they recrawl them within minutes instead of days. Google does
 * not take part. The key is `INDEXNOW_KEY` (set it on the production site only);
 * the engines check it at `INDEXNOW_KEY_PATH` (src/app/indexnow-key.txt/route.ts).
 * `/api/revalidate` submits after the admin or the blog generator clears the
 * `blog-posts` cache.
 */
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
export const INDEXNOW_KEY_PATH = "/indexnow-key.txt";

/** Posts published or edited this recently count as changed. */
export const RECENT_CHANGE_WINDOW_MS = 2 * 60 * 60 * 1000;

/** IndexNow's own limits: 8–128 letters, digits and dashes; 10,000 URLs a call. */
const KEY_PATTERN = /^[A-Za-z0-9-]{8,128}$/;
const MAX_URLS = 10_000;

export type IndexNowPostRow = {
  slug: string;
  published_at: string | null;
  updated_at?: string | null;
};

export type IndexNowResult =
  | { submitted: number; status: number }
  | { skipped: string }
  | { error: string };

/** The configured key, or null when it is missing or not a valid IndexNow key. */
export function indexNowKey(value: string | undefined = process.env.INDEXNOW_KEY): string | null {
  const key = value?.trim() ?? "";
  return KEY_PATTERN.test(key) ? key : null;
}

/**
 * Canonical URLs of live posts published or edited in the last `windowMs`, plus
 * the /news list when there is at least one. Posts not live yet are left out:
 * they would still be 404 when the engines come.
 */
export function recentlyChangedPostUrls(
  rows: readonly IndexNowPostRow[],
  now: number = Date.now(),
  windowMs: number = RECENT_CHANGE_WINDOW_MS,
): string[] {
  const since = now - windowMs;
  const urls = new Set<string>();
  for (const row of rows) {
    const slug = row.slug?.trim();
    const published = Date.parse(row.published_at ?? "");
    if (!slug || !Number.isFinite(published) || published > now) continue;
    const updated = Date.parse(row.updated_at ?? "");
    const changed = Number.isFinite(updated) ? Math.max(published, updated) : published;
    if (changed >= since) urls.add(blogPostUrl(slug));
  }
  if (urls.size > 0) urls.add(absoluteUrl("/news", "en"));
  return [...urls];
}

/** The JSON body IndexNow expects; only URLs on this site are kept. */
export function indexNowPayload(urls: readonly string[], key: string) {
  const urlList = [...new Set(urls)]
    .filter((url) => url === CANONICAL_SITE_ORIGIN || url.startsWith(`${CANONICAL_SITE_ORIGIN}/`))
    .slice(0, MAX_URLS);
  return {
    host: SITE_DOMAIN,
    key,
    keyLocation: `${CANONICAL_SITE_ORIGIN}${INDEXNOW_KEY_PATH}`,
    urlList,
  };
}

/**
 * Sends the URLs to IndexNow. Never throws: a failure only costs the faster
 * recrawl, so it comes back as `{ error }` for the caller to report.
 */
export async function submitIndexNow(
  urls: readonly string[],
  key: string,
  fetchImpl: typeof fetch = fetch,
  timeoutMs = 5000,
): Promise<IndexNowResult> {
  const payload = indexNowPayload(urls, key);
  if (payload.urlList.length === 0) return { skipped: "no post changed recently" };
  try {
    const response = await fetchImpl(INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    // 200 = accepted, 202 = accepted while the key is being checked.
    if (response.ok) return { submitted: payload.urlList.length, status: response.status };
    return { error: `IndexNow answered ${response.status} ${response.statusText}`.trim() };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}
