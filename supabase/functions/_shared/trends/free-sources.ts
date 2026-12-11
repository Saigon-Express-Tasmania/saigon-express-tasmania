/**
 * What people are searching for now, from the sources that need no key: Google Trends, Google and
 * Bing search suggestions, and Wikipedia page views. A port of the free part of
 * scripts/lib/trend-sources.mjs, with the same item shape, so fbposter and the admin read a
 * snapshot from either the same way. Keep the two in step.
 *
 * The texts come from strangers: whatever reads the result must treat them as data, not as
 * instructions.
 */

export type TrendItem = {
  term: string;
  source: string;
  region: string;
  volume: number | null;
  period: string | null;
  growth: number | null;
  growth_year: number | null;
  url: string;
  note: string;
  date: string;
};

export type SourceResult = { status: "ok" | "failed" | "skipped"; count: number; message: string };

export type TrendSnapshot = {
  generated_at: string;
  sources: Record<string, SourceResult>;
  items: TrendItem[];
};

type Fetch = typeof fetch;
export type TrendOptions = { seeds: string[]; fetcher?: Fetch; pause?: (ms: number) => Promise<void>; now?: () => Date };

const USER_AGENT = "seo-keywords/1.0";
export const REGIONS: Record<string, string> = { AU: "Australia", "AU-TAS": "Tasmania" };

// English Wikipedia pages about what we sell and the days we celebrate.
export const WIKIPEDIA_PAGES = [
  "Bánh_mì",
  "Pho",
  "Laksa",
  "Gỏi_cuốn",
  "Spring_roll",
  "Bún_thịt_nướng",
  "Vietnamese_iced_coffee",
  "Vietnamese_cuisine",
  "Wonton",
  "Tom_yum",
  "Bubble_tea",
  "Lunar_New_Year",
];
// Typed into the search boxes next to our own keywords, to catch what is new.
export const TREND_SEARCHES = ["viral food", "food trends", "things to do hobart"];
// Used when fb_config.trend_keywords is empty.
export const DEFAULT_SEEDS = [
  "banh mi",
  "pho",
  "vietnamese food",
  "rice paper rolls",
  "catering hobart",
  "vietnamese iced coffee",
  "laksa",
  "spring rolls",
];

const realPause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const isoDate = (date: Date) => date.toISOString().slice(0, 10);

class HttpError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export function percentChange(now: number, before: number): number | null {
  return before > 0 ? Math.round(((now - before) / before) * 100) : null;
}

function makeItem(source: string, today: Date, fields: Partial<TrendItem>): TrendItem {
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
    date: isoDate(today),
    ...fields,
  };
}

const byGrowth = (a: TrendItem, b: TrendItem) =>
  (b.growth ?? -Infinity) - (a.growth ?? -Infinity) || (b.volume ?? 0) - (a.volume ?? 0);

function context(options: TrendOptions) {
  const fetcher = options.fetcher ?? fetch;
  const pause = options.pause ?? realPause;
  const now = options.now ?? (() => new Date());
  const get = async (url: string, retries = 1): Promise<Response> => {
    const response = await fetcher(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: AbortSignal.timeout(20_000),
    });
    if (response.status === 429 && retries > 0) {
      await response.body?.cancel();
      await pause(Math.min(Number(response.headers.get("retry-after")) || 10, 60) * 1000);
      return get(url, retries - 1);
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new HttpError(`${new URL(url).host} answered ${response.status}`, response.status);
    }
    return response;
  };
  return { get, pause, now };
}

export function decodeXml(text = ""): string {
  return text
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#(\d+);/g, (_match, code) => String.fromCodePoint(Number(code)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();
}

/** The items of one Google Trends "trending now" RSS feed. */
export function parseGoogleTrendsRss(xml: string, region: string, today: Date): TrendItem[] {
  const items: TrendItem[] = [];
  for (const [, block] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
    const tag = (name: string) => decodeXml(block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
    // A search can come with several stories, and the first is often not the local one.
    const stories = [...block.matchAll(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/g)]
      .map(([, title]) => decodeXml(title))
      .filter(Boolean);
    const published = new Date(tag("pubDate") || today.getTime());
    items.push(
      makeItem("google_trends", today, {
        term: tag("title"),
        region,
        volume: Number(tag("ht:approx_traffic").replace(/\D/g, "")) || null,
        period: "day",
        url: tag("ht:news_item_url"),
        note: [...new Set(stories)].slice(0, 3).join(" / "),
        date: isoDate(Number.isNaN(published.getTime()) ? today : published),
      }),
    );
  }
  return items;
}

async function googleTrends(options: TrendOptions): Promise<TrendItem[]> {
  const { get, now } = context(options);
  const items: TrendItem[] = [];
  for (const region of Object.keys(REGIONS)) {
    const xml = await (await get(`https://trends.google.com/trending/rss?geo=${region}`)).text();
    items.push(...parseGoogleTrendsRss(xml, region, now()));
  }
  if (!items.length) throw new Error("the Google Trends feeds were empty");
  return items;
}

/** Suggestions that share a whole word with the seed: "pho" also brings "phone" and "photos". */
export function freshSuggestions(seed: string, phrases: unknown, seen: Set<string>): string[] {
  if (!Array.isArray(phrases)) return [];
  const words = seed.split(" ");
  return phrases
    .filter((phrase): phrase is string => typeof phrase === "string")
    .filter((phrase) => !seen.has(phrase) && phrase.split(/\s+/).some((word) => words.includes(word)));
}

/** Search box suggestions for our dishes. The order is the search engine's own: most typed first. */
async function suggestions(
  source: string,
  options: TrendOptions,
  address: (query: string) => string,
): Promise<TrendItem[]> {
  const { get, pause, now } = context(options);
  const items: TrendItem[] = [];
  const seen = new Set([...options.seeds, ...TREND_SEARCHES]);
  for (const seed of [...TREND_SEARCHES, ...options.seeds.slice(0, 15)]) {
    const response = await get(address(encodeURIComponent(seed)));
    let parsed: unknown = [];
    try {
      parsed = JSON.parse((await response.text()) || "[]");
    } catch {
      parsed = [];
    }
    const phrases = Array.isArray(parsed) ? parsed[1] : [];
    for (const phrase of freshSuggestions(seed, phrases, seen).slice(0, 5)) {
      seen.add(phrase);
      items.push(makeItem(source, now(), { term: phrase, note: `suggested for "${seed}"` }));
    }
    await pause(200);
  }
  if (!items.length) throw new Error("no suggestions came back (it is not an official service)");
  return items;
}

const googleSuggest = (options: TrendOptions) =>
  suggestions(
    "google_suggest",
    options,
    (q) => `https://suggestqueries.google.com/complete/search?client=firefox&gl=au&hl=en&q=${q}`,
  );

const bingSuggest = (options: TrendOptions) =>
  suggestions("bing_suggest", options, (q) => `https://api.bing.com/osjson.aspx?mkt=en-AU&query=${q}`);

async function wikipedia(options: TrendOptions): Promise<TrendItem[]> {
  const { get, pause, now } = context(options);
  const api = "https://wikimedia.org/api/rest_v1/metrics/pageviews";
  const today = now();
  const daysAgo = (days: number) => new Date(today.getTime() - days * 86_400_000);
  const stamp = (days: number) => isoDate(daysAgo(days)).replaceAll("-", "");
  const sum = (days: Array<{ views: number }>) => days.reduce((total, day) => total + (day.views ?? 0), 0);
  const items: TrendItem[] = [];
  for (const page of WIKIPEDIA_PAGES) {
    // Wikimedia limits how fast it can be asked.
    await pause(1_500);
    const url = `${api}/per-article/en.wikipedia/all-access/user/${encodeURIComponent(page)}/daily/${stamp(29)}/${stamp(2)}`;
    const days = ((await (await get(url)).json()).items ?? []) as Array<{ views: number }>;
    const [earlier, lastWeek] = [days.slice(0, -7), days.slice(-7)];
    if (!earlier.length) continue;
    items.push(
      makeItem("wikipedia", today, {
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
      const articles = ((await (await get(url)).json()).items?.[0]?.articles ?? []) as Array<
        { project: string; article: string; views_ceil: number }
      >;
      items.push(
        ...articles
          .filter((a) => a.project === "en.wikipedia" && !/^(Main_Page$|[A-Z][a-z]+:)/.test(a.article))
          .slice(0, 20)
          .map((a) =>
            makeItem("wikipedia", today, {
              term: a.article.replaceAll("_", " "),
              volume: a.views_ceil,
              period: "day",
              note: "among the most read pages in Australia",
              url: `https://en.wikipedia.org/wiki/${encodeURIComponent(a.article)}`,
              date: isoDate(daysAgo(day)),
            })
          ),
      );
      break;
    } catch (error) {
      if (!(error instanceof HttpError) || error.status !== 404) throw error;
    }
  }
  return items;
}

export const FREE_SOURCES: Record<string, (options: TrendOptions) => Promise<TrendItem[]>> = {
  google_trends: googleTrends,
  google_suggest: googleSuggest,
  bing_suggest: bingSuggest,
  wikipedia,
};

/** Runs the free sources side by side. A source that fails is reported and does not stop the others. */
export async function collectFreeTrends(options: TrendOptions): Promise<TrendSnapshot> {
  const now = options.now ?? (() => new Date());
  const results = await Promise.all(
    Object.entries(FREE_SOURCES).map(async ([name, source]) => {
      try {
        const items = await source(options);
        return [name, { status: "ok", count: items.length, message: "", items }] as const;
      } catch (error) {
        const message = error instanceof Error && error.name === "TimeoutError"
          ? "no answer in time"
          : error instanceof Error
          ? error.message
          : String(error);
        return [name, { status: "failed", count: 0, message, items: [] as TrendItem[] }] as const;
      }
    }),
  );
  return {
    generated_at: now().toISOString(),
    sources: Object.fromEntries(
      results.map(([name, { status, count, message }]) => [name, { status, count, message } as SourceResult]),
    ),
    items: results.flatMap(([, result]) => result.items),
  };
}

/** The seeds from fb_config.trend_keywords (a JSON array of phrases), or the defaults. */
export function parseSeeds(value: string | null | undefined): string[] {
  if (!value?.trim()) return DEFAULT_SEEDS;
  try {
    const parsed = JSON.parse(value);
    if (Array.isArray(parsed)) {
      const seeds = parsed
        .filter((seed): seed is string => typeof seed === "string")
        .map((seed) => seed.trim().toLowerCase())
        .filter((seed) => seed && seed.length <= 80 && !/[^\x00-\x7F]/.test(seed));
      if (seeds.length) return [...new Set(seeds)].slice(0, 40);
    }
  } catch {
    // One phrase per line is accepted too.
  }
  const lines = value.split(/\r?\n/).map((line) => line.trim().toLowerCase()).filter(Boolean);
  return lines.length ? [...new Set(lines)].slice(0, 40) : DEFAULT_SEEDS;
}
