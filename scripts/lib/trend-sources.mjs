/**
 * What people are searching for and watching, from as many sources as we can read.
 *
 * Every source returns items of one shape:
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
 */

import { googleAdsClient, MAX_IDEA_SEEDS, monthlyGrowth, percentChange } from "./google-ads.mjs";
import { googleRequest, readServiceAccount, SEARCH_CONSOLE_SCOPE } from "./google-auth.mjs";

const SITE = "saigonexpress.com.au";
const USER_AGENT = "seo-keywords/1.0";
const REGIONS = { AU: "Australia", "AU-TAS": "Tasmania" };

// English Wikipedia pages about what we sell and the days we celebrate.
const WIKIPEDIA_PAGES = [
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
const TREND_SEARCHES = ["viral food", "food trends", "things to do hobart"];
const VIDEO_SEARCHES = ["vietnamese food", "banh mi", "food trend australia"];

/** The source cannot run because it is not set up. */
class NotSetUp extends Error {}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const isoDate = (date) => date.toISOString().slice(0, 10);
const daysAgo = (days) => new Date(Date.now() - days * 86_400_000);

function item(source, fields) {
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

async function get(url, { headers = {}, retries = 1 } = {}) {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, ...headers },
    signal: AbortSignal.timeout(20_000),
  });
  if (response.status === 429 && retries > 0) {
    await pause(Math.min(Number(response.headers.get("retry-after")) || 10, 60) * 1000);
    return get(url, { headers, retries: retries - 1 });
  }
  if (!response.ok) {
    const error = new Error(`${new URL(url).host} answered ${response.status}`);
    error.status = response.status;
    throw error;
  }
  return response;
}

const byGrowth = (a, b) => (b.growth ?? -Infinity) - (a.growth ?? -Infinity) || (b.volume ?? 0) - (a.volume ?? 0);

// ---------------------------------------------------------------------------
// Google, with the service account
// ---------------------------------------------------------------------------

async function googleAds({ env, root, seeds }) {
  const ads = googleAdsClient(env, { root });
  if (!ads) throw new NotSetUp("needs GOOGLE_SERVICE_ACCOUNT_FILE and GOOGLE_ADS_CUSTOMER_ID");
  const items = [];
  // Small areas have small, jumpy figures, so a keyword needs a minimum to count.
  for (const [region, minimum] of [
    ["AU", 100],
    ["AU-TAS", 20],
  ]) {
    const location = await ads.location(REGIONS[region]);
    const ideas = new Map();
    for (const request of [
      { site: SITE },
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
}

async function searchConsole({ env, root }) {
  const account = readServiceAccount(env, root);
  if (!account) throw new NotSetUp("needs GOOGLE_SERVICE_ACCOUNT_FILE");
  const api = "https://searchconsole.googleapis.com/webmasters/v3/sites";
  const sites = (await googleRequest(account, SEARCH_CONSOLE_SCOPE, api)).siteEntry ?? [];
  const site = sites
    .filter((s) => s.siteUrl.includes(SITE) && s.permissionLevel !== "siteUnverifiedUser")
    // "sc-domain:" covers every address of the site.
    .sort((a, b) => b.siteUrl.startsWith("sc-domain:") - a.siteUrl.startsWith("sc-domain:"))[0];
  if (!site) throw new Error(`the service account is not a user of ${SITE} in Search Console`);

  const query = async (from, to) => {
    const url = `${api}/${encodeURIComponent(site.siteUrl)}/searchAnalytics/query`;
    const body = { startDate: isoDate(daysAgo(from)), endDate: isoDate(daysAgo(to)), dimensions: ["query"], rowLimit: 1000 };
    const rows = (await googleRequest(account, SEARCH_CONSOLE_SCOPE, url, { body })).rows ?? [];
    return new Map(rows.map((row) => [row.keys[0], row]));
  };
  // The last two or three days are incomplete.
  const [now, before] = [await query(30, 3), await query(58, 31)];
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
}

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

async function googleTrends() {
  const items = [];
  for (const region of Object.keys(REGIONS)) {
    const xml = await (await get(`https://trends.google.com/trending/rss?geo=${region}`)).text();
    for (const [, block] of xml.matchAll(/<item>([\s\S]*?)<\/item>/g)) {
      const tag = (name) => decodeXml(block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]);
      // A search can come with several stories, and the first is often not the local one.
      const stories = [...block.matchAll(/<ht:news_item_title>([\s\S]*?)<\/ht:news_item_title>/g)]
        .map(([, title]) => decodeXml(title))
        .filter(Boolean);
      items.push(
        item("google_trends", {
          term: tag("title"),
          region,
          volume: Number(tag("ht:approx_traffic").replace(/\D/g, "")) || null,
          period: "day",
          url: tag("ht:news_item_url"),
          note: [...new Set(stories)].slice(0, 3).join(" / "),
          date: isoDate(new Date(tag("pubDate") || Date.now())),
        }),
      );
    }
  }
  if (!items.length) throw new Error("the Google Trends feeds were empty");
  return items;
}

/** Search box suggestions for our dishes. The order is the search engine's own: most typed first. */
async function suggestions(source, seeds, address) {
  const items = [];
  const seen = new Set([...seeds, ...TREND_SEARCHES]);
  for (const seed of [...TREND_SEARCHES, ...seeds.slice(0, 15)]) {
    const response = await get(address(encodeURIComponent(seed)));
    const [, phrases = []] = JSON.parse((await response.text()) || "[]");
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

const googleSuggest = ({ seeds }) =>
  suggestions("google_suggest", seeds, (q) => `https://suggestqueries.google.com/complete/search?client=firefox&gl=au&hl=en&q=${q}`);

const bingSuggest = ({ seeds }) =>
  suggestions("bing_suggest", seeds, (q) => `https://api.bing.com/osjson.aspx?mkt=en-AU&query=${q}`);

async function wikipedia() {
  const api = "https://wikimedia.org/api/rest_v1/metrics/pageviews";
  const items = [];
  const stamp = (days) => isoDate(daysAgo(days)).replaceAll("-", "");
  const sum = (days) => days.reduce((total, day) => total + day.views, 0);
  for (const page of WIKIPEDIA_PAGES) {
    // Wikimedia limits how fast it can be asked.
    await pause(1_500);
    const url = `${api}/per-article/en.wikipedia/all-access/user/${encodeURIComponent(page)}/daily/${stamp(29)}/${stamp(2)}`;
    const days = (await (await get(url)).json()).items ?? [];
    const [earlier, lastWeek] = [days.slice(0, -7), days.slice(-7)];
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
      const { articles } = (await (await get(url)).json()).items[0];
      items.push(
        ...articles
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
      if (error.status !== 404) throw error;
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// Optional keys
// ---------------------------------------------------------------------------

async function youtube({ env }) {
  const key = env.YOUTUBE_API_KEY;
  if (!key) throw new NotSetUp("needs YOUTUBE_API_KEY");
  const api = "https://www.googleapis.com/youtube/v3";
  const headers = { "X-Goog-Api-Key": key };
  const found = new Map();
  for (const q of VIDEO_SEARCHES) {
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
    const data = await (await get(`${api}/search?${params}`, { headers })).json();
    for (const video of data.items ?? []) found.set(video.id.videoId, q);
  }
  if (!found.size) return [];
  const params = new URLSearchParams({ part: "snippet,statistics", id: [...found.keys()].join(",") });
  const data = await (await get(`${api}/videos?${params}`, { headers })).json();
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
    .sort((a, b) => b.volume - a.volume)
    .slice(0, 20);
}

async function pinterest({ env }) {
  const token = env.PINTEREST_ACCESS_TOKEN;
  if (!token) throw new NotSetUp("needs PINTEREST_ACCESS_TOKEN");
  const items = [];
  for (const [type, note] of [
    ["growing", "growing over the last quarter"],
    ["seasonal", "seasonal, growing now"],
  ]) {
    const url = `https://api.pinterest.com/v5/trends/keywords/AU+NZ/top/${type}?interests=food_and_drinks&limit=30`;
    const data = await (await get(url, { headers: { Authorization: `Bearer ${token}` } })).json();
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
}

// ---------------------------------------------------------------------------

export const SOURCES = {
  google_ads: googleAds,
  search_console: searchConsole,
  google_trends: googleTrends,
  google_suggest: googleSuggest,
  bing_suggest: bingSuggest,
  wikipedia,
  youtube,
  pinterest,
};

/**
 * Runs the sources side by side. `seeds` are our own search phrases, the most important first.
 * Returns { generated_at, sources: { name: { status, count, message } }, items }.
 */
export async function collectTrends({ names = Object.keys(SOURCES), env = process.env, root, seeds, log = () => {} }) {
  const unknown = names.filter((name) => !SOURCES[name]);
  if (unknown.length) {
    throw new Error(`Unknown source: ${unknown.join(", ")}. Choose from: ${Object.keys(SOURCES).join(", ")}.`);
  }
  const results = await Promise.all(
    names.map(async (name) => {
      let result;
      try {
        const items = await SOURCES[name]({ env, root, seeds });
        result = { status: "ok", count: items.length, message: "", items };
      } catch (error) {
        const status = error instanceof NotSetUp ? "skipped" : "failed";
        const message = error.name === "TimeoutError" ? "no answer in time" : error.message;
        result = { status, count: 0, message, items: [] };
      }
      log(name, result);
      return [name, result];
    }),
  );
  return {
    generated_at: new Date().toISOString(),
    sources: Object.fromEntries(results.map(([name, { status, count, message }]) => [name, { status, count, message }])),
    items: results.flatMap(([, result]) => result.items),
  };
}
