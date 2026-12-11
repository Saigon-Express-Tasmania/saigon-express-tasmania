/**
 * The free trend sources (supabase/functions/_shared/seo/trend-sources.ts) with made-up answers:
 * node --test scripts/lib/trend-sources.test.mjs
 * Nothing here reaches Google, Bing or Wikimedia.
 */

import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { DEFAULT_SEO_CONFIG } from "../../supabase/functions/_shared/seo/config.ts";
import { autocomplete, collectTrends } from "../../supabase/functions/_shared/seo/trend-sources.ts";

const realFetch = globalThis.fetch;
const realSetTimeout = globalThis.setTimeout;
let calls;
let answer;

beforeEach(() => {
  calls = [];
  answer = () => {
    throw new Error("no answer set");
  };
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return answer(String(url));
  };
  // The sources wait between requests to be polite. Not here.
  globalThis.setTimeout = (callback, _ms, ...args) => realSetTimeout(callback, 0, ...args);
});
afterEach(() => {
  globalThis.fetch = realFetch;
  globalThis.setTimeout = realSetTimeout;
});

const FEED = `<?xml version="1.0"?><rss><channel>
<item>
  <title>weather tomorrow</title>
  <ht:approx_traffic>2,000+</ht:approx_traffic>
  <pubDate>Mon, 7 Dec 2026 10:00:00 -0800</pubDate>
  <ht:news_item><ht:news_item_title>Storm warning for Hawaii</ht:news_item_title><ht:news_item_url>https://example.com/hawaii</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title><![CDATA[Hobart set for 30&#176; scorcher]]></ht:news_item_title><ht:news_item_url>https://example.com/hobart</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title>Storm warning for Hawaii</ht:news_item_title><ht:news_item_url>https://example.com/again</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title>Rain &amp; wind in Sydney</ht:news_item_title><ht:news_item_url>https://example.com/sydney</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title>A fourth story</ht:news_item_title><ht:news_item_url>https://example.com/four</ht:news_item_url></ht:news_item>
</item>
<item><title>no stories</title><ht:approx_traffic>500+</ht:approx_traffic></item>
</channel></rss>`;

test("Google Trends keeps up to three different stories for each search", async () => {
  answer = () => new Response(FEED);
  const trends = await collectTrends({ names: ["google_trends"], seeds: ["pho"] });
  assert.deepEqual(trends.sources.google_trends, { status: "ok", count: 4, message: "" });
  assert.deepEqual(calls, [
    "https://trends.google.com/trending/rss?geo=AU",
    "https://trends.google.com/trending/rss?geo=AU-TAS",
  ]);
  const [weather, quiet] = trends.items;
  assert.equal(weather.term, "weather tomorrow");
  assert.equal(weather.volume, 2000);
  assert.equal(weather.url, "https://example.com/hawaii");
  assert.equal(weather.note, "Storm warning for Hawaii / Hobart set for 30° scorcher / Rain & wind in Sydney");
  assert.equal(weather.date, "2026-12-07");
  assert.equal(quiet.note, "");
  assert.deepEqual(
    trends.items.map((item) => item.region),
    ["AU", "AU", "AU-TAS", "AU-TAS"],
  );
});

test("an empty feed is a failure, not an empty list", async () => {
  answer = () => new Response("<rss><channel></channel></rss>");
  const trends = await collectTrends({ names: ["google_trends"], seeds: ["pho"] });
  assert.equal(trends.sources.google_trends.status, "failed");
  assert.match(trends.sources.google_trends.message, /empty/);
});

test("suggestions share a whole word with what was typed, and none repeats", async () => {
  answer = (url) => {
    const typed = decodeURIComponent(new URL(url).searchParams.get("q") ?? new URL(url).searchParams.get("query"));
    const phrases = {
      pho: ["pho", "pho near me", "phone repair", "viral food festival", "pho hobart"],
      "viral food": ["viral food festival", "viral food", "viral food tiktok"],
    };
    return Response.json([typed, phrases[typed] ?? []]);
  };
  const trends = await collectTrends({ names: ["google_suggest", "bing_suggest"], seeds: ["pho"] });
  const google = trends.items.filter((item) => item.source === "google_suggest");
  assert.deepEqual(
    google.map((item) => [item.term, item.note]),
    [
      ["viral food festival", 'suggested for "viral food"'],
      ["viral food tiktok", 'suggested for "viral food"'],
      ["pho near me", 'suggested for "pho"'],
      ["pho hobart", 'suggested for "pho"'],
    ],
  );
  assert.ok(calls.some((url) => url.startsWith("https://api.bing.com/osjson.aspx?mkt=en-AU&query=pho")));
  assert.equal(trends.sources.bing_suggest.count, 4);
});

test("Wikipedia: our pages by growth, then Australia's most read without the site's own pages", async () => {
  const day = (views) => ({ views });
  answer = (url) => {
    if (url.includes("/per-article/")) {
      // Laksa doubled in the last week; the others did not move.
      const views = url.includes("/Laksa/") ? [...Array(21).fill(10), ...Array(7).fill(20)] : Array(28).fill(10);
      return Response.json({ items: views.map(day) });
    }
    if (url.includes("/top-per-country/")) {
      // The latest day is not published yet.
      if (!calls.some((earlier) => earlier !== url && earlier.includes("/top-per-country/"))) {
        return new Response("", { status: 404 });
      }
      const articles = [
        { article: "Main_Page", project: "en.wikipedia", views_ceil: 900000 },
        { article: "Special:Search", project: "en.wikipedia", views_ceil: 500000 },
        { article: "Taste_of_Summer", project: "en.wikipedia", views_ceil: 3000 },
        { article: "Pho", project: "de.wikipedia", views_ceil: 2000 },
      ];
      return Response.json({ items: [{ articles }] });
    }
    throw new Error(`unexpected request: ${url}`);
  };
  const trends = await collectTrends({ names: ["wikipedia"], seeds: [] });
  assert.equal(trends.sources.wikipedia.status, "ok");
  const [first] = trends.items;
  assert.deepEqual([first.term, first.growth, first.volume, first.region], ["Laksa", 100, 140, "world"]);
  const australia = trends.items.filter((item) => item.region === "AU");
  assert.deepEqual(
    australia.map((item) => [item.term, item.volume, item.note]),
    [["Taste of Summer", 3000, "among the most read pages in Australia"]],
  );
  assert.equal(calls.filter((url) => url.includes("/top-per-country/")).length, 2);
});

test("the pages and searches come from the settings", async () => {
  answer = (url) => {
    if (url.includes("/per-article/")) return Response.json({ items: Array(28).fill({ views: 5 }) });
    if (url.includes("/top-per-country/")) return new Response("", { status: 404 });
    const typed = decodeURIComponent(new URL(url).searchParams.get("q") ?? "");
    return Response.json([typed, [`${typed} hobart`]]);
  };
  const setup = {
    config: { ...DEFAULT_SEO_CONFIG, wikipediaPages: ["Banh_cuon"], trendSearches: ["night market"] },
    keys: {},
  };
  const trends = await collectTrends({ names: ["wikipedia", "google_suggest"], setup, seeds: [] });
  assert.deepEqual(
    trends.items.map((item) => item.term),
    ["Banh cuon", "night market hobart"],
  );
  assert.equal(calls.filter((url) => url.includes("/per-article/")).length, 1);
});

test("without names, only the sources switched on in the settings run", async () => {
  answer = () => new Response(FEED);
  const setup = { config: { ...DEFAULT_SEO_CONFIG, trendSources: ["google_trends"] }, keys: {} };
  const trends = await collectTrends({ setup, seeds: [] });
  assert.deepEqual(Object.keys(trends.sources), ["google_trends"]);
});

test("autocomplete merges Google and Bing, without the seed itself", async () => {
  answer = (url) =>
    url.includes("bing.com")
      ? Response.json(["pho", ["pho", "Pho Hobart", "pho broth"]])
      : Response.json(["pho", ["pho near me", "pho hobart"]]);
  assert.deepEqual((await autocomplete("pho")).sort(), ["pho broth", "pho hobart", "pho near me"]);
});
