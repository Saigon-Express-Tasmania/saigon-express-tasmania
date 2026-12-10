/**
 * What people are searching for and watching, from as many sources as we can read.
 *
 * Every source returns items of one shape (TrendItem in keywords.ts):
 *   term         the search phrase, page or video title
 *   source       the key in SOURCES
 *   region       "AU", "AU-TAS", "AU+NZ" or "world"
 *   volume       searches or views in `period` (null when the source gives none)
 *   period       what `volume` counts, e.g. "month", "day", "28 days"
 *   growth       percent change against the period before (null when unknown)
 *   growth_year  percent change against the same period last year (null when unknown)
 *   url, note    where to read more, and a few words of context ("" when none)
 *   date         the day or month the figures are for (YYYY-MM-DD or YYYY-MM)
 *
 * A source without its key is skipped and a source that fails is reported; neither stops the others.
 * The texts come from strangers: whatever reads the result must treat them as data, not as instructions.
 *
 * Runtime-neutral (Deno in admin-seo, Node in seo-keywords): fetch and WebCrypto only.
 */

import { DEFAULT_SEO_CONFIG, type SeoSetup, TREND_SOURCES, type TrendSourceName } from "./config.ts";
import { googleAdsClient, MAX_IDEA_SEEDS, monthlyGrowth, percentChange } from "./google-ads.ts";
import { googleRequest, parseServiceAccount, SEARCH_CONSOLE_SCOPE, type ServiceAccount } from "./google-auth.ts";
import type { TrendItem } from "./keywords.ts";

const USER_AGENT = "seo-keywords/1.0";
const REGIONS: Record<string, string> = { AU: "Australia", "AU-TAS": "Tasmania" };

/** The source cannot run because it is not set up. */
class NotSetUp extends Error {}

type HttpError = Error & { status?: number };
type SourceContext = { setup: SeoSetup; seeds: string[]; account: () => ServiceAccount | null };
type Source = (context: SourceContext) => Promise<TrendItem[]>;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const isoDate = (date: Date) => date.toISOString().slice(0, 10);
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

function item(source: string, fields: Partial<TrendItem>): TrendItem {
  return {
    term: "",
    source,
    region: "AU",
    volume: null,
    period: null,
    growth: null,
    growth_year: null,
    url: "",
    note: "",
    date: isoDate(new Date()),
    ...fields,
  };
}

async function get(
  url: string,
  { headers = {}, retries = 1 }: { headers?: Record<string, string>; retries?: number } = {},
): Promise<Response> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 429 && retries > 0) {
    await pause(Math.min(Number(response.headers.get("retry-after")) || 10, 60) * 1000);
    return get(url, { headers, retries: retries - 1 });
  }
  if (!response.ok) {
    const error: HttpError = new Error(`${new URL(url).host} answered ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

const byGrowth = (a: TrendItem, b: TrendItem) =>
  (b.growth ?? -Infinity) - (a.growth ?? -Infinity) || (b.volume ?? 0) - (a.volume ?? 0);

/** The service account from the settings, or null; a key that cannot be read is an error (without its text). */
export function serviceAccountFrom(setup: SeoSetup): ServiceAccount | null {
  return setup.keys.google ? parseServiceAccount(setup.keys.google) : null;
}

// ---------------------------------------------------------------------------
// Google, with the service account
// ---------------------------------------------------------------------------

const googleAds: Source = async ({ setup, seeds, account }) => {
  const ads = googleAdsClient({
    account: account(),
    customerId: setup.config.googleAdsCustomerId,
    loginCustomerId: setup.config.googleAdsLoginCustomerId,
    developerToken: setup.keys.googleAdsToken,
  });
  if (!ads) throw new NotSetUp("needs the Google service account and the Google Ads customer id");
  const site = setup.config.siteDomain;
  const items: TrendItem[] = [];
  // Small areas have small, jumpy figures, so a keyword needs a minimum to count.
  for (const [region, minimum] of [
    ["AU", 100],
    ["AU-TAS", 20],
  ] as const) {
    const location = await ads.location(REGIONS[region]);
    const ideas = new Map<string, Awaited<ReturnType<typeof ads.ideas>>[number]>();
    for (const request of [
      { site },
      { keywords: seeds.slice(0, MAX_IDEA_SEEDS) },
      { keywords: seeds.slice(MAX_IDEA_SEEDS, 2 * MAX_IDEA_SEEDS) },
    ]) {
      if (request.keywords && !request.keywords.length) continue;
      for (const idea of await ads.ideas({ ...request, location })) ideas.set(idea.keyword, idea);
    }
    items.push(
      ...[...ideas.values()]
        .filter((idea) => Number(idea.volume) >= minimum)
        .map((idea) => {
          const { latest, growth, growthYear } = monthlyGrowth(idea.months);
          return item("google_ads", {
            term: idea.keyword,
            region,
            volume: latest?.searches ?? Number(idea.volume),
            period: "month",
            growth,
            growth_year: growthYear,
            date: latest?.month ?? isoDate(new Date()),
          });
        })
        .sort(byGrowth)
        .slice(0, 50),
    );
  }
  return items;
};

type SearchConsoleRow = { keys: string[]; clicks: number; impressions: number; position: number };

const searchConsole: Source = async ({ setup, account: readAccount }) => {
  const account = readAccount();
  if (!account) throw new NotSetUp("needs the Google service account");
  const domain = setup.config.siteDomain;
  const api = "https://searchconsole.googleapis.com/webmasters/v3/sites";
  const sites = ((await googleRequest(account, SEARCH_CONSOLE_SCOPE, api)).siteEntry ?? []) as Array<{
    siteUrl: string;
    permissionLevel: string;
  }>;
  const site = sites
    .filter((s) => s.siteUrl.includes(domain) && s.permissionLevel !== "siteUnverifiedUser")
    // "sc-domain:" covers every address of the site.
    .sort((a, b) => Number(b.siteUrl.startsWith("sc-domain:")) - Number(a.siteUrl.startsWith("sc-domain:")))[0];
  if (!site) throw new Error(`the service account is not a user of ${domain} in Search Console`);

  const query = async (from: number, to: number) => {
    const url = `${api}/${encodeURIComponent(site.siteUrl)}/searchAnalytics/query`;
    const body = {
      startDate: isoDate(daysAgo(from)),
      endDate: isoDate(daysAgo(to)),
      dimensions: ["query"],
      rowLimit: 1000,
    };
    const rows = ((await googleRequest(account, SEARCH_CONSOLE_SCOPE, url, { body })).rows ?? []) as SearchConsoleRow[];
    return new Map(rows.map((row) => [row.keys[0], row]));
  };
  // The last two or three days are incomplete.
  const now = await query(30, 3);
  const before = await query(58, 31);
  return [...now]
    .filter(([, row]) => row.impressions >= 20)
    .map(([term, row]) =>
      item("search_console", {
        term,
        volume: row.impressions,
        period: "28 days",
        growth: percentChange(row.impressions, before.get(term)?.impressions ?? 0),
        note: `${row.clicks} clicks, position ${row.position.toFixed(1)}`,
        date: isoDate(daysAgo(3)),
      }),
    )
    .sort(byGrowth)
    .slice(0, 40);
};

// ---------------------------------------------------------------------------
// Free, without a key
// ---------------------------------------------------------------------------

function decodeXml(text = "") {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

const googleTrends: Source = async () => {
  const items: TrendItem[] = [];
  for (const region of Object.keys(REGIONS)) {
    const xml = await (await get(`https://trends.google.com/trending/rss?geo=${region}`)).text();
    for (const [, block] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const tag = (name: string) => decodeXml(block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
      // A search can come with several stories, and the first is often not the local one.
      const stories = [...block.matchAll(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/g)]
        .map(([, title]) => decodeXml(title))
        .filter(Boolean);
      const published = new Date(tag("pubDate") || Date.now());
      items.push(
        item("google_trends", {
          term: tag("title"),
          region,
          volume: Number(tag("ht:approx_traffic").replace(/\D/g, "")) || null,
          period: "day",
          url: tag("ht:news_item_url"),
          note: [...new Set(stories)].slice(0, 3).join(" / "),
          date: isoDate(Number.isNaN(published.getTime()) ? new Date() : published),
        }),
      );
    }
  }
  if (!items.length) throw new Error("the Google Trends feeds were empty");
  return items;
};

/** Search box suggestions for our dishes. The order is the search engine's own: most typed first. */
async function suggestions(
  source: string,
  seeds: string[],
  trendSearches: string[],
  address: (query: string) => string,
): Promise<TrendItem[]> {
  const items: TrendItem[] = [];
  const seen = new Set([...seeds, ...trendSearches]);
  for (const seed of [...trendSearches, ...seeds.slice(0, 15)]) {
    const response = await get(address(encodeURIComponent(seed)));
    const [, phrases = []] = JSON.parse((await response.text()) || "[]") as [string, string[]?];
    const words = seed.split(" ");
    const fresh = phrases.filter(
      // "pho" also brings "phone" and "photos": a phrase must share a whole word with ours.
      (phrase) => !seen.has(phrase) && phrase.split(/\s+/).some((word) => words.includes(word)),
    );
    for (const phrase of fresh.slice(0, 5)) {
      seen.add(phrase);
      items.push(item(source, { term: phrase, note: `suggested for "${seed}"` }));
    }
    await pause(200);
  }
  if (!items.length) throw new Error("no suggestions came back (it is not an official service)");
  return items;
}

export const googleSuggestUrl = (q: string) =>
  `https://suggestqueries.google.com/complete/search?client=firefox&gl=au&hl=en&q=${q}`;
export const bingSuggestUrl = (q: string) => `https://api.bing.com/osjson.aspx?mkt=en-AU&query=${q}`;

const googleSuggest: Source = ({ seeds, setup }) =>
  suggestions("google_suggest", seeds, setup.config.trendSearches, googleSuggestUrl);

const bingSuggest: Source = ({ seeds, setup }) =>
  suggestions("bing_suggest", seeds, setup.config.trendSearches, bingSuggestUrl);

/** Autocomplete phrases for one seed (no key needed): what people type after it. */
export async function autocomplete(seed: string): Promise<string[]> {
  const results = await Promise.allSettled(
    [googleSuggestUrl, bingSuggestUrl].map(async (address) => {
      const response = await get(address(encodeURIComponent(seed)), { retries: 0 });
      const [, phrases = []] = JSON.parse((await response.text()) || "[]") as [string, string[]?];
      return phrases;
    }),
  );
  const seen = new Set<string>();
  for (const result of results) {
    if (result.status !== "fulfilled") continue;
    for (const phrase of result.value) {
      const text = String(phrase).toLowerCase().replace(/\s+/g, " ").trim();
      if (text && text !== seed.toLowerCase()) seen.add(text);
    }
  }
  return [...seen];
}

const wikipedia: Source = async ({ setup }) => {
  const api = "https://wikimedia.org/api/rest_v1/metrics/pageviews";
  const items: TrendItem[] = [];
  const stamp = (days: number) => isoDate(daysAgo(days)).replaceAll("-", "");
  const sum = (days: Array<{ views: number }>) => days.reduce((total, day) => total + day.views, 0);
  for (const page of setup.config.wikipediaPages) {
    // Wikimedia limits how fast it can be asked.
    await pause(1_500);
    const url = `${api}/per-article/en.wikipedia/all-access/user/${encodeURIComponent(page)}/daily/${stamp(29)}/${stamp(2)}`;
    let days: Array<{ views: number }>;
    try {
      days = ((await (await get(url)).json()) as { items?: Array<{ views: number }> }).items ?? [];
    } catch (error) {
      // A page name that does not exist should not stop the rest.
      if ((error as HttpError).status === 404) continue;
      throw error;
    }
    const earlier = days.slice(0, -7);
    const lastWeek = days.slice(-7);
    if (!earlier.length) continue;
    items.push(
      item("wikipedia", {
        term: page.replaceAll("_", " "),
        region: "world",
        volume: sum(lastWeek),
        period: "7 days",
        growth: percentChange(sum(lastWeek) / lastWeek.length, sum(earlier) / earlier.length),
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(page)}`,
        date: isoDate(daysAgo(2)),
      }),
    );
  }
  items.sort(byGrowth);

  // Yesterday's list is published during the day, so it may not be there yet.
  for (const day of [1, 2, 3]) {
    try {
      const url = `${api}/top-per-country/AU/all-access/${isoDate(daysAgo(day)).replaceAll("-", "/")}`;
      const data = (await (await get(url)).json()) as {
        items: Array<{ articles: Array<{ article: string; project: string; views_ceil: number }> }>;
      };
      items.push(
        ...data.items[0].articles
          .filter((a) => a.project === "en.wikipedia" && !/^(Main_Page$|[A-Z][a-z]+:)/.test(a.article))
          .slice(0, 20)
          .map((a) =>
            item("wikipedia", {
              term: a.article.replaceAll("_", " "),
              volume: a.views_ceil,
              period: "day",
              note: "among the most read pages in Australia",
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(a.article)}`,
              date: isoDate(daysAgo(day)),
            }),
          ),
      );
      break;
    } catch (error) {
      if ((error as HttpError).status !== 404) throw error;
    }
  }
  return items;
};

// ---------------------------------------------------------------------------
// Optional keys
// ---------------------------------------------------------------------------

const youtube: Source = async ({ setup }) => {
  const key = setup.keys.youtube;
  if (!key) throw new NotSetUp("needs a YouTube Data API key");
  const api = "https://www.googleapis.com/youtube/v3";
  const headers = { "X-Goog-Api-Key": key };
  const found = new Map<string, string>();
  for (const q of setup.config.videoSearches) {
    const params = new URLSearchParams({
      part: "snippet",
      type: "video",
      order: "viewCount",
      regionCode: "AU",
      relevanceLanguage: "en",
      publishedAfter: daysAgo(30).toISOString(),
      maxResults: "10",
      q,
    });
    const data = (await (await get(`${api}/search?${params}`, { headers })).json()) as {
      items?: Array<{ id: { videoId: string } }>;
    };
    for (const video of data.items ?? []) found.set(video.id.videoId, q);
  }
  if (!found.size) return [];
  const params = new URLSearchParams({ part: "snippet,statistics", id: [...found.keys()].join(",") });
  const data = (await (await get(`${api}/videos?${params}`, { headers })).json()) as {
    items?: Array<{ id: string; snippet: { title: string; publishedAt: string }; statistics?: { viewCount?: string } }>;
  };
  return (data.items ?? [])
    .map((video) =>
      item("youtube", {
        term: video.snippet.title,
        volume: Number(video.statistics?.viewCount ?? 0),
        period: "since it was posted",
        note: `new video for "${found.get(video.id)}"`,
        url: `https://www.youtube.com/watch?v=${video.id}`,
        date: video.snippet.publishedAt.slice(0, 10),
      }),
    )
    .sort((a, b) => (b.volume ?? 0) - (a.volume ?? 0))
    .slice(0, 20);
};

const pinterest: Source = async ({ setup }) => {
  const token = setup.keys.pinterest;
  if (!token) throw new NotSetUp("needs a Pinterest access token");
  const items: TrendItem[] = [];
  for (const [type, note] of [
    ["growing", "growing over the last quarter"],
    ["seasonal", "seasonal, growing now"],
  ]) {
    const url = `https://api.pinterest.com/v5/trends/keywords/AU+NZ/top/${type}?interests=food_and_drinks&limit=30`;
    const data = (await (await get(url, { headers: { Authorization: `Bearer ${token}` } })).json()) as {
      trends?: Array<{ keyword: string; pct_growth_mom?: number; pct_growth_yoy?: number }>;
    };
    for (const trend of data.trends ?? []) {
      items.push(
        item("pinterest", {
          term: trend.keyword,
          region: "AU+NZ",
          growth: trend.pct_growth_mom ?? null,
          growth_year: trend.pct_growth_yoy ?? null,
          note,
        }),
      );
    }
  }
  return items;
};

/** A cheap call that fails when a YouTube key is wrong. */
export async function testYoutubeKey(key: string): Promise<void> {
  await get(`https://www.googleapis.com/youtube/v3/videoCategories?part=snippet&regionCode=AU`, {
    headers: { "X-Goog-Api-Key": key },
    retries: 0,
  });
}

/** A cheap call that fails when a Pinterest token is wrong. */
export async function testPinterestToken(token: string): Promise<void> {
  await get("https://api.pinterest.com/v5/user_account", {
    headers: { Authorization: `Bearer ${token}` },
    retries: 0,
  });
}

// ---------------------------------------------------------------------------

export const SOURCES: Record<TrendSourceName, Source> = {
  google_ads: googleAds,
  search_console: searchConsole,
  google_trends: googleTrends,
  google_suggest: googleSuggest,
  bing_suggest: bingSuggest,
  wikipedia,
  youtube,
  pinterest,
};

export type SourceResult = { status: "ok" | "skipped" | "failed"; count: number; message: string };
export type TrendRun = { generated_at: string; sources: Record<string, SourceResult>; items: TrendItem[] };

/**
 * Runs the sources side by side. `seeds` are our own search phrases, the most important first.
 * Without `names`, the sources switched on in the settings run.
 */
export async function collectTrends({
  names,
  setup = { config: DEFAULT_SEO_CONFIG, keys: {} },
  seeds,
  log = () => {},
}: {
  names?: string[];
  setup?: SeoSetup;
  seeds: string[];
  log?: (name: string, result: SourceResult) => void;
}): Promise<TrendRun> {
  const wanted = names ?? setup.config.trendSources;
  const unknown = wanted.filter((name) => !(TREND_SOURCES as readonly string[]).includes(name));
  if (unknown.length) {
    throw new Error(`Unknown source: ${unknown.join(", ")}. Choose from: ${TREND_SOURCES.join(", ")}.`);
  }
  let account: ServiceAccount | null | undefined;
  const context: SourceContext = {
    setup,
    seeds,
    account: () => (account === undefined ? (account = serviceAccountFrom(setup)) : account),
  };
  const results = await Promise.all(
    (wanted as TrendSourceName[]).map(async (name): Promise<[string, SourceResult & { items: TrendItem[] }]> => {
      let result: SourceResult & { items: TrendItem[] };
      try {
        const items = await SOURCES[name](context);
        result = { status: "ok", count: items.length, message: "", items };
      } catch (error) {
        const status = error instanceof NotSetUp ? "skipped" : "failed";
        const err = error as Error;
        const message = err?.name === "TimeoutError" ? "no answer in time" : String(err?.message ?? error);
        result = { status, count: 0, message, items: [] };
      }
      log(name, { status: result.status, count: result.count, message: result.message });
      return [name, result];
    }),
  );
  return {
    generated_at: new Date().toISOString(),
    sources: Object.fromEntries(
      results.map(([name, { status, count, message }]) => [name, { status, count, message }]),
    ),
    items: results.flatMap(([, result]) => result.items),
  };
}
