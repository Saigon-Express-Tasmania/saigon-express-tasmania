/**
 * The automation that runs on Supabase (weekly keywords, weekly blog batch), without any model,
 * database or network: the publishing times, the kinds of post, the keyword checks, and whole runs
 * step by step with a fake Claude, an in-memory database and a fake fetch.
 *
 * Run with `npm run test:automation`. The migration's SQL (next run times, queue, access) is not
 * covered here.
 */
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { rulesModule, RULES_MODULE } from "../scripts/sync-blog-rules.mjs";
import {
  checkPicks,
  gatherPhrases,
  type Phrase,
  uncoveredPhrases,
  volumeUpdates,
  weeklySeeds,
} from "../supabase/functions/_shared/automation/keywords.ts";
import {
  DEFAULT_BLOG_OPTIONS,
  parseBlogOptions,
  parseKeywordOptions,
} from "../supabase/functions/_shared/automation/options.ts";
import type { Deps, Run } from "../supabase/functions/_shared/automation/runs.ts";
import { hobartInstant, monthStart, publishSlots, slotTypes } from "../supabase/functions/_shared/automation/slots.ts";
import { runStep } from "../supabase/functions/_shared/automation/steps.ts";
import { typeAfter } from "../supabase/functions/_shared/blog/pipeline.ts";
import { parseSeoConfig } from "../supabase/functions/_shared/seo/config.ts";
import {
  competitorFinder,
  type KeywordRow,
  keywordsCompete,
  normalizeKeyword,
  type TrendItem,
} from "../supabase/functions/_shared/seo/keywords.ts";
import { MemoryDb } from "./stubs/memory-db.ts";

const shared = path.resolve(__dirname, "../supabase/functions/_shared");
const iso = (dates: Date[]) => dates.map((d) => d.toISOString());

// ---------------------------------------------------------------------------
// Shared modules
// ---------------------------------------------------------------------------

describe("shared code", () => {
  it("has the writing rules and the brand brief of scripts/ (npm run blog:rules)", () => {
    expect(fs.readFileSync(RULES_MODULE, "utf8").replace(/\r\n/g, "\n")).toBe(rulesModule());
  });

  it("stays runtime-neutral: Node, the browser and Deno all import it", () => {
    for (const folder of ["automation", "blog", "seo"]) {
      for (const name of fs.readdirSync(path.join(shared, folder))) {
        const source = fs.readFileSync(path.join(shared, folder, name), "utf8");
        expect(source, name).not.toMatch(/from "(npm|node|jsr):|\bDeno\.|https:\/\/esm\.sh/);
      }
    }
  });
});

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

describe("options", () => {
  it("fills in what is missing or wrong", () => {
    expect(parseBlogOptions({})).toEqual(DEFAULT_BLOG_OPTIONS);
    expect(parseBlogOptions(null)).toEqual(DEFAULT_BLOG_OPTIONS);
    expect(
      parseBlogOptions({ everyDays: "3", publishTime: "8:30", types: ["news", "poem"], publish: false, monthlyBudgetUsd: 0 }),
    ).toEqual({ everyDays: 3, publishTime: "08:30", types: ["news"], publish: false, monthlyBudgetUsd: 0 });
    expect(parseBlogOptions({ everyDays: 0, publishTime: "25:00", types: [], monthlyBudgetUsd: -5 })).toEqual({
      ...DEFAULT_BLOG_OPTIONS,
      everyDays: 1,
      monthlyBudgetUsd: 0,
    });
    expect(parseKeywordOptions({ count: 99 })).toEqual({ count: 30 });
    expect(parseKeywordOptions({ count: "" })).toEqual({ count: 10 });
  });
});

// ---------------------------------------------------------------------------
// Publishing times and kinds
// ---------------------------------------------------------------------------

describe("publishing times", () => {
  it("is 9 am in Hobart on both sides of a clock change", () => {
    // Daylight saving ended on 4 April 2027 and started on 4 October 2026.
    expect(hobartInstant({ year: 2027, month: 4, day: 3 }, "09:00").toISOString()).toBe("2027-04-02T22:00:00.000Z");
    expect(hobartInstant({ year: 2027, month: 4, day: 4 }, "09:00").toISOString()).toBe("2027-04-03T23:00:00.000Z");
    expect(hobartInstant({ year: 2026, month: 10, day: 3 }, "09:00").toISOString()).toBe("2026-10-02T23:00:00.000Z");
    expect(hobartInstant({ year: 2026, month: 10, day: 4 }, "09:00").toISOString()).toBe("2026-10-03T22:00:00.000Z");
    expect(monthStart(new Date("2026-12-31T20:00:00Z")).toISOString()).toBe("2026-12-31T13:00:00.000Z");
  });

  // Monday 7:00 am, as the cron job starts it.
  const batch = (n: number) => new Date(Date.parse("2026-12-20T20:00:40Z") + n * 7 * 86_400_000);
  const week = { everyDays: 2, publishTime: "09:00" };

  it("keeps a post every 2 days from batch to batch", () => {
    const all: Date[] = [];
    for (let n = 0; n < 6; n++) {
      const slots = publishSlots({ ...week, now: batch(n), nextBatchAt: batch(n + 1), lastPublishAt: all.at(-1) ?? null });
      expect(slots.length).toBeGreaterThanOrEqual(3);
      expect(slots.length).toBeLessThanOrEqual(4);
      // Every post can be read for half a day before it goes live.
      expect(slots[0].getTime() - batch(n).getTime()).toBeGreaterThanOrEqual(12 * 3_600_000);
      all.push(...slots);
    }
    for (let i = 1; i < all.length; i++) expect(all[i].getTime() - all[i - 1].getTime()).toBe(2 * 86_400_000);
  });

  it("starts again tomorrow after a pause, and adds nothing to a full week", () => {
    const now = batch(0);
    const long = publishSlots({ ...week, now, nextBatchAt: batch(1), lastPublishAt: new Date("2026-11-01T00:00:00Z") });
    expect(long[0].toISOString()).toBe("2026-12-21T22:00:00.000Z");
    expect(publishSlots({ ...week, now, nextBatchAt: batch(1), lastPublishAt: new Date("2026-12-27T22:00:00Z") })).toEqual([]);
  });

  it("writes the number of posts asked for, and a week's worth when the schedule is off", () => {
    const now = batch(0);
    expect(iso(publishSlots({ ...week, now, nextBatchAt: null, lastPublishAt: null, count: 1 }))).toEqual([
      "2026-12-21T22:00:00.000Z",
    ]);
    expect(publishSlots({ ...week, now, nextBatchAt: null, lastPublishAt: null })).toHaveLength(4);
    expect(publishSlots({ ...week, everyDays: 1, now, nextBatchAt: null, lastPublishAt: null })).toHaveLength(7);
  });
});

describe("kinds of post", () => {
  const all = ["seo", "recipe", "news"] as const;

  it("takes turns, with the news first", () => {
    expect(slotTypes({ last: "news", types: [...all], count: 4, seoLeft: 9 })).toEqual(["news", "seo", "recipe", "seo"]);
    expect(slotTypes({ last: "seo", types: [...all], count: 3, seoLeft: 9 })).toEqual(["news", "recipe", "seo"]);
    expect(slotTypes({ last: undefined, types: [...all], count: 1, seoLeft: 9 })).toEqual(["seo"]);
  });

  it("keeps to the kinds that are switched on", () => {
    expect(slotTypes({ last: "seo", types: ["seo", "news"], count: 3, seoLeft: 9 })).toEqual(["news", "seo", "news"]);
    expect(slotTypes({ last: "seo", types: ["recipe"], count: 2, seoLeft: 9 })).toEqual(["recipe", "recipe"]);
    expect(typeAfter("recipe", ["recipe"])).toBe("recipe");
  });

  it("writes no more articles than there are keywords", () => {
    expect(slotTypes({ last: "news", types: ["seo", "recipe"], count: 4, seoLeft: 1 })).toEqual([
      "seo", "recipe", "recipe", "recipe",
    ]);
    expect(slotTypes({ last: "news", types: ["seo"], count: 4, seoLeft: 2 })).toEqual(["seo", "seo"]);
    expect(slotTypes({ last: "news", types: ["seo"], count: 4, seoLeft: 0 })).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------

let nextId = 1;
const keyword = (text: string, values: Partial<KeywordRow> = {}): KeywordRow => ({
  id: nextId++,
  keyword: text,
  normalized: normalizeKeyword(text),
  language: "en",
  keyword_group: "blog",
  category: "Food guides",
  priority: "P3",
  target_page: "/news",
  notes: "",
  season_start: null,
  season_end: null,
  needs_research: false,
  status: "active",
  source: "csv",
  avg_monthly_searches: null,
  competition: null,
  cpc_low_aud: null,
  cpc_high_aud: null,
  monthly_searches: null,
  volume_updated: null,
  ...values,
});

const trend = (term: string, values: Partial<TrendItem> = {}): TrendItem => ({
  term,
  source: "google_suggest",
  region: "AU",
  volume: null,
  period: null,
  growth: null,
  growth_year: null,
  url: null,
  note: "",
  date: null,
  ...values,
});

describe("weekly keywords", () => {
  const now = new Date("2026-12-20T19:00:00Z");

  it("finds competing keywords the way keywordsCompete does", () => {
    const list = ["pho recipe", "what is banh mi", "rice paper rolls hobart", "banh mi vs pork roll", "vegan pho", "laksa"];
    const phrases = [...list, "how to make pho", "banh mi", "best rice paper rolls in hobart", "pork roll vs banh mi", "bun cha", "laksa near me", "recipe"];
    for (const phrase of phrases) {
      const expected = list.filter((k) => keywordsCompete(phrase, k));
      const found = competitorFinder(list)(phrase);
      if (expected.length) expect(expected, phrase).toContain(found);
      else expect(found, phrase).toBeNull();
    }
  });

  it("types different dishes into the search boxes each week", () => {
    const rows = Array.from({ length: 60 }, (_, i) => keyword(`dish ${i}`, { keyword_group: "dish" }));
    const first = weeklySeeds(rows, now);
    const second = weeklySeeds(rows, new Date(now.getTime() + 7 * 86_400_000));
    expect(first).toHaveLength(24);
    expect(new Set(first).size).toBe(24);
    expect(first.filter((s) => second.includes(s))).toEqual([]);
    expect(weeklySeeds([], now).length).toBeGreaterThan(0);
  });

  it("offers only phrases that are new and don't compete with ours", () => {
    const phrases = gatherPhrases({
      trends: [trend("Pho recipe"), trend("bún chả recipe"), trend("what is laksa"), trend("日本"), trend("xx")],
      suggestions: [{ seed: "how to make goi ga", phrases: ["how to make goi ga salad", "how to cook pho"] }],
      ads: [{ keyword: "bun cha recipe", variants: [], volume: "320", competition: "Low", bidLow: "", bidHigh: "", months: [] }],
      uncovered: [],
      keywords: [keyword("pho recipe")],
      postKeywords: ["what is laksa"],
    });
    expect(phrases.map((p) => p.text)).toEqual(["bun cha recipe", "how to make goi ga salad"]);
    expect(phrases[0]).toMatchObject({ source: "ads", volume: 320 });
  });

  it("finds new dishes and stores", () => {
    const found = uncoveredPhrases(
      {
        products: [
          { name: "2 x Bánh Xèo (GF)", category: "Pancakes", product_type: "alacarte" },
          { name: "Beef Pho", category: "Pho", product_type: "alacarte" },
          { name: "Party Box", category: null, product_type: "catering" },
        ],
        stores: [{ name: "Sorell", suburb: "Sorell" }],
      },
      [keyword("beef pho hobart"), keyword("takeaway sorell")],
    );
    expect(found.map((p) => [p.text, p.page?.target])).toEqual([
      ["banh xeo", "/menu/[item]"],
      ["party box", "/catering/[item]"],
      ["vietnamese restaurant sorell", "/stores"],
      ["pho sorell", "/stores"],
      ["banh mi sorell", "/stores"],
    ]);
  });

  const pick = (phrase: number, values = {}) => ({
    phrase,
    category: "Recipes",
    season_start: "",
    season_end: "",
    needs_research: false,
    note: "",
    ...values,
  });
  const phrases: Phrase[] = [
    { text: "bun cha recipe", source: "trend", detail: "" },
    { text: "how to make bun cha", source: "trend", detail: "" },
    { text: "what is cao lau", source: "trend", detail: "" },
    { text: "hobart food festival", source: "ads", detail: "", volume: 90 },
    { text: "banh xeo", source: "discover", detail: "", page: { group: "dish", category: "Pancakes", target: "/menu/[item]", note: "menu item: Bánh Xèo" } },
  ];
  const options = { phrases, categories: ["Recipes", "Local guides"], count: 10, now };

  it("saves only listed phrases, never two about the same thing", () => {
    const { rows, rejected } = checkPicks({
      ...options,
      picks: [pick(1), pick(2), pick(99), pick(0), pick(3, { category: "Politics" })],
    });
    expect(rows.map((r) => r.keyword)).toEqual(["bun cha recipe"]);
    expect(rejected).toHaveLength(4);
    expect(checkPicks({ ...options, count: 1, picks: [pick(1), pick(3)] }).rows).toHaveLength(1);
  });

  it("writes the season and research notes the keyword list reads", () => {
    const { rows } = checkPicks({
      ...options,
      picks: [
        pick(4, { category: "Local guides", season_start: "Dec", season_end: "Feb", needs_research: true, note: "dates and stalls" }),
        pick(3, { note: "a Hoi An noodle dish" }),
        pick(5, { season_start: "Dec", needs_research: true }),
      ],
    });
    expect(rows[0]).toMatchObject({
      notes: "season Dec-Feb; research: dates and stalls; found 2026-12-21",
      season_start: 12,
      season_end: 2,
      needs_research: true,
      target_page: "/news",
      keyword_group: "blog",
      avg_monthly_searches: 90,
      source: "ads",
      priority: "P3",
    });
    expect(rows[1]).toMatchObject({ keyword_group: "question", season_start: null, needs_research: false });
    expect(rows[2]).toMatchObject({ keyword_group: "dish", category: "Pancakes", target_page: "/menu/[item]", season_start: null, needs_research: false });
  });

  it("gives Google Ads figures to every spelling of a keyword", () => {
    const rows = [keyword("rice paper rolls"), keyword("Bánh mì"), keyword("laksa")];
    const result = {
      keyword: "rice paper roll",
      variants: ["rice paper rolls", "banh mi"],
      volume: "1900",
      competition: "Low",
      bidLow: "0.50",
      bidHigh: "1.20",
      months: [],
    };
    const updates = volumeUpdates(rows, [result], "USD", "2026-12-21");
    expect(updates.map((r) => r.keyword)).toEqual(["rice paper rolls", "Bánh mì"]);
    expect(updates[0]).toMatchObject({ avg_monthly_searches: 1900, cpc_low_aud: null, volume_updated: "2026-12-21" });
  });
});

// ---------------------------------------------------------------------------
// Whole runs
// ---------------------------------------------------------------------------

const NOW = new Date("2026-12-20T20:00:00Z");
const SLOT = "2026-12-21T22:00:00.000Z";
const filler = (n: number) => Array.from({ length: n }, (_, i) => (i % 12 === 11 ? "broth." : "noodle")).join(" ");
const recipe = (title: string) => ({
  title,
  excerpt: "A bun cha recipe for home.",
  category: "RECIPES",
  tags: ["bun cha"],
  featured_photo: "wikimedia:1",
  inline_photos: [],
  related_slugs: ["old-post"],
  content_markdown: [
    "This bun cha recipe is easy.",
    "Serves: 4 | Prep time: 20 minutes | Cook time: 15 minutes",
    "## Ingredients",
    "- 500 g pork\n- 200 g vermicelli",
    "## Method",
    "1. Grill the pork.\n2. Cook the noodles.\n3. Serve.",
    `## Tips for this bun cha recipe\n\n${filler(850)} See [our menu](/menu) and [catering](/catering).`,
  ].join("\n\n"),
});
const plan = (primary: string) => ({
  primary_keyword: primary,
  secondary_keywords: ["grilled pork"],
  working_title: "Bun cha at home",
  angle: "Easy",
  category: "RECIPES",
  outline: ["Ingredients", "Method"],
  photo_briefs: [{ query: "bun cha", shows: "a bowl" }],
  internal_links: ["/menu"],
  news_story_url: "",
});

const wikimediaPage = {
  pageid: 1,
  title: "File:Bun cha.jpg",
  imageinfo: [
    {
      width: 1600,
      height: 1000,
      mime: "image/jpeg",
      url: "https://upload.example/full.jpg",
      thumburl: "https://upload.example/thumb.jpg",
      thumbwidth: 640,
      thumbheight: 400,
      descriptionurl: "https://commons.wikimedia.org/wiki/File:Bun_cha.jpg",
      extmetadata: {
        Artist: { value: "An" },
        LicenseShortName: { value: "CC BY 4.0" },
        LicenseUrl: { value: "https://creativecommons.org/licenses/by/4.0" },
        ImageDescription: { value: "Bun cha" },
      },
    },
  ],
};

type Call = { step: string; request: { messages: Array<{ role: string; content: unknown }> } };

/** Answers each structured request from `answers`, by what its schema asks for. */
function fakeClaude(answers: { plan?: unknown[]; article?: unknown[]; picks?: unknown[]; research?: string[] }) {
  const requests: Array<Record<string, unknown>> = [];
  const create = async (request: Record<string, unknown>) => {
    requests.push(request);
    const schema = (request.output_config as { format?: { schema: { properties: object } } }).format?.schema.properties;
    const kind = !schema ? "research" : "content_markdown" in schema ? "article" : "picks" in schema ? "picks" : "plan";
    const answer = answers[kind]?.shift();
    if (answer === undefined) throw new Error(`no ${kind} answer left`);
    if (answer instanceof Error) throw answer;
    return {
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      usage: { input_tokens: 1000, output_tokens: 1000 },
      content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }],
    };
  };
  return { requests, client: { beta: { messages: { create } } } };
}

describe("runs", () => {
  let db: MemoryDb;
  let posted: Array<{ url: string; token: string | null; body: string }>;
  let logged: Call[];
  let uploads: string[];
  let photosFound = true;

  beforeEach(() => {
    posted = [];
    logged = [];
    uploads = [];
    photosFound = true;
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    const fakeFetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith("/sitemap.xml")) return new Response("<urlset><url><loc>https://shop.example/menu</loc></url></urlset>");
      if (url.endsWith("/api/revalidate")) {
        posted.push({ url, token: new Headers(init?.headers).get("x-revalidate-token"), body: String(init?.body) });
        return Response.json({ ok: true });
      }
      if (url.includes("commons.wikimedia.org/w/api.php")) {
        return Response.json({ query: { pages: photosFound ? [wikimediaPage] : [] } });
      }
      if (url.endsWith(".jpg")) return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/jpeg" } });
      if (url.includes("suggestqueries") || url.includes("osjson")) {
        return Response.json(["x", ["bun cha recipe easy", "food hampers tasmania"]]);
      }
      return new Response("no", { status: 404 });
    };
    vi.stubGlobal("fetch", fakeFetch);
    nextId = 1;
    db = new MemoryDb(
      {
        automation_schedules: [
          { task: "seo_keywords", options: { count: 5 }, next_run_at: null },
          { task: "blog_posts", options: {}, next_run_at: "2026-12-27T20:00:00Z" },
        ],
        automation_runs: [],
        blog_posts: [
          {
            id: 1, slug: "old-post", title: "Old post", category: "FOOD GUIDE", tags: [], is_published: true,
            published_at: "2026-11-01T00:00:00Z", created_at: "2026-11-01T00:00:00Z", primary_keyword: "what is pho",
            reference: { generated: { by: "scripts/generate-blog-post.mjs", type: "news", keyword: "what is pho" } },
          },
        ],
        settings: [{ key: "site_url", value: "https://shop.example" }],
        products: [],
        store_locations: [],
        seo_keywords: [
          keyword("bun cha recipe", { category: "Recipes" }),
          keyword("what is pho"),
          keyword("north south food"),
          keyword("hobart summer markets", { category: "Local guides", needs_research: true, notes: "research: dates" }),
        ],
        seo_trend_runs: [],
        seo_trend_items: [],
      },
      {
        blog_posts: () => ({ created_at: NOW.toISOString() }),
        automation_runs: () => ({ status: "queued", state: {}, note: "", step: "", attempts: 0, cost_usd: 0 }),
      },
    );
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const deps = (claude: ReturnType<typeof fakeClaude> | null, values: Partial<Deps> = {}): Deps => ({
    service: db as unknown as Deps["service"],
    setup: { config: parseSeoConfig({ photoProviders: ["wikimedia", "catalogue"], trendSources: ["google_suggest"] }), keys: {} },
    claude: claude?.client ?? null,
    upload: async (file) => {
      uploads.push(file);
      return `https://cdn.example/${file}`;
    },
    imageSize: () => ({ width: 1600, height: 1000 }),
    revalidateSecret: "token",
    logCall: async (_run, call) => void logged.push(call as unknown as Call),
    now: () => NOW,
    signal: new AbortController().signal,
    fetch: globalThis.fetch,
    ...values,
  });

  const addRun = (values: Partial<Run>) =>
    db.add("automation_runs", {
      trigger: "schedule", status: "queued", input: {}, step: "", state: {}, note: "", error: null, attempts: 0,
      publish_at: null, parent_id: null, post_id: null, created_by: null, not_before: NOW.toISOString(),
      created_at: NOW.toISOString(), cost_usd: 0, ...values,
    }).id as number;
  const run = (id: number) => db.rows("automation_runs").find((r) => r.id === id) as unknown as Run & Record<string, unknown>;

  /** Claims the run as automation_claim() does, does one step, and returns the step it is at then. */
  async function tick(id: number, d: Deps) {
    const row = run(id);
    Object.assign(row, { status: "running", attempts: row.attempts + 1 });
    await runStep(d, structuredClone(row) as Run);
    return `${run(id).status}:${run(id).step}`;
  }

  it("writes a post step by step, revises it once, and schedules it", async () => {
    const claude = fakeClaude({
      plan: [plan("bun cha recipe")],
      // The first draft leaves the keyword out of its title.
      article: [recipe("Grilled pork at home"), recipe("An easy bun cha recipe")],
    });
    const d = deps(claude);
    const id = addRun({ kind: "blog_post", input: { type: "recipe" }, publish_at: SLOT });
    expect(await tick(id, d)).toBe("running:photos");
    expect(await tick(id, d)).toBe("running:write");
    expect(await tick(id, d)).toBe("running:revise");
    expect(await tick(id, d)).toBe("running:save");
    expect(await tick(id, d)).toBe("done:save");

    const post = db.rows("blog_posts").at(-1)!;
    expect(post).toMatchObject({
      slug: "an-easy-bun-cha-recipe",
      is_published: true,
      published_at: SLOT,
      primary_keyword: "bun cha recipe",
      featured_image_url: "https://cdn.example/blog-posts/generated/an-easy-bun-cha-recipe/wikimedia-1.jpg",
    });
    expect((post.reference as { generated: object }).generated).toMatchObject({
      by: "automation", runId: id, type: "recipe", revised: true, checks: { errors: [] },
    });
    expect(uploads).toHaveLength(1);
    expect(db.rows("blog_post_related")).toMatchObject([{ post_id: post.id, related_post_id: 1 }]);
    expect(run(id)).toMatchObject({ post_id: post.id, note: '"An easy bun cha recipe"', error: null });
    expect(Number(run(id).cost_usd)).toBeCloseTo(3 * 0.024, 3);
    expect(logged.map((c) => c.step)).toEqual(["plan", "write", "revise"]);
    // The go-live run waits for the publishing time.
    expect(db.rows("automation_runs").at(-1)).toMatchObject({ kind: "blog_live", post_id: post.id, not_before: SLOT });
    // The writer is shown the photo, and reads the dates of the day the post goes live.
    const write = JSON.stringify(claude.requests[1]);
    expect(write).toContain('"media_type":"image/jpeg"');
    expect(write).toContain("Tuesday 22 December 2026");
    // The revision continues the same conversation, so it reads it from the cache.
    expect((claude.requests[2].messages as unknown[])[0]).toEqual((claude.requests[1].messages as unknown[])[0]);
  });

  it("saves a post that still fails the checks as a draft, with the reason", async () => {
    const claude = fakeClaude({ plan: [plan("bun cha recipe")], article: [recipe("Pork"), recipe("Pork")] });
    const id = addRun({ kind: "blog_post", input: { type: "recipe" }, publish_at: SLOT });
    for (let i = 0; i < 5; i++) await tick(id, deps(claude));
    expect(run(id)).toMatchObject({ status: "done" });
    expect(run(id).note).toMatch(/saved as a draft, because it still fails 1 check: The title does not use/);
    expect(db.rows("blog_posts").at(-1)).toMatchObject({ is_published: false });
    expect(db.rows("automation_runs").some((r) => r.kind === "blog_live")).toBe(false);
  });

  it("saves drafts when asked to, or when publishing is switched off", async () => {
    for (const draft of [true, false]) {
      db.rows("automation_schedules")[1].options = draft ? {} : { publish: false };
      const claude = fakeClaude({ plan: [plan(draft ? "bun cha recipe" : "north south food bun cha recipe")], article: [recipe("An easy bun cha recipe with north south food")] });
      const id = addRun({ kind: "blog_post", input: { type: "recipe", ...(draft ? { draft } : {}) }, publish_at: SLOT });
      for (let i = 0; i < 5 && run(id).status !== "done"; i++) await tick(id, deps(claude));
      expect(db.rows("blog_posts").at(-1), run(id).error as string).toMatchObject({ is_published: false });
    }
    expect(db.rows("automation_runs").some((r) => r.kind === "blog_live")).toBe(false);
  });

  it("researches a news post first, and a topic whose notes ask for it", async () => {
    const news = addRun({ kind: "blog_post", input: { type: "news" }, publish_at: SLOT });
    const notes = "A story: https://news.example/story";
    expect(await tick(news, deps(fakeClaude({ research: [notes] })))).toBe("running:plan");
    expect(run(news).state.research.sources[0].url).toBe("https://news.example/story");

    const topic = addRun({ kind: "blog_post", input: { type: "seo" }, publish_at: SLOT });
    const claude = fakeClaude({ plan: [plan("hobart summer markets"), plan("hobart summer markets")], research: [notes] });
    expect(await tick(topic, deps(claude))).toBe("running:research");
    expect(await tick(topic, deps(claude))).toBe("running:plan");
    expect(await tick(topic, deps(claude))).toBe("running:photos");
    expect(JSON.stringify(claude.requests[2])).toContain("https://news.example/story");
  });

  it("tries a failed step once more, then gives up", async () => {
    const id = addRun({ kind: "blog_post", input: { type: "recipe" }, publish_at: SLOT });
    // "what is pho" is another post's keyword.
    const claude = fakeClaude({ plan: [plan("what is pho"), new Error("overloaded")] });
    expect(await tick(id, deps(claude))).toBe("running:");
    expect(run(id)).toMatchObject({ attempts: 1, error: expect.stringContaining("already the keyword of /news/old-post") });
    expect(Date.parse(run(id).not_before as string)).toBeGreaterThan(NOW.getTime());
    expect(Number(run(id).cost_usd)).toBeGreaterThan(0);
    expect(await tick(id, deps(claude))).toBe("failed:");
    expect(run(id).error).toBe("overloaded");
  });

  it("gives up when a step never came back twice", async () => {
    const id = addRun({ kind: "blog_post", input: { type: "recipe" }, step: "write", attempts: 2 });
    expect(await tick(id, deps(fakeClaude({})))).toBe("failed:write");
    expect(run(id).error).toMatch(/stopped twice/);
  });

  it("does not save the post twice, nor after it was stopped", async () => {
    const claude = () => fakeClaude({ plan: [plan("bun cha recipe")], article: [recipe("An easy bun cha recipe")] });
    const saved = addRun({ kind: "blog_post", input: { type: "recipe" }, publish_at: SLOT });
    const d = deps(claude());
    for (let i = 0; i < 4; i++) await tick(saved, d);
    expect(run(saved).status).toBe("done");
    const count = db.rows("blog_posts").length;
    // The function died after saving the post, before saving the run.
    Object.assign(run(saved), { status: "running", post_id: null });
    await tick(saved, d);
    expect(db.rows("blog_posts")).toHaveLength(count);
    expect(run(saved)).toMatchObject({ status: "done", post_id: db.rows("blog_posts").at(-1)!.id });
    expect(db.rows("automation_runs").filter((r) => r.kind === "blog_live")).toHaveLength(1);

    db.tables.blog_posts = db.rows("blog_posts").slice(0, 1);
    const stopped = addRun({ kind: "blog_post", input: { type: "recipe" }, publish_at: SLOT });
    const e = deps(claude());
    for (let i = 0; i < 3; i++) await tick(stopped, e);
    const claimed = structuredClone(run(stopped)) as Run;
    run(stopped).status = "cancelled";
    await runStep(e, claimed);
    expect(db.rows("blog_posts")).toHaveLength(1);
    expect(run(stopped).status).toBe("cancelled");
  });

  it("queues the week's posts, once", async () => {
    const id = addRun({ kind: "blog_week" });
    const d = deps(fakeClaude({}));
    expect(await tick(id, d)).toBe("done:");
    const queued = () => db.rows("automation_runs").filter((r) => r.kind === "blog_post");
    expect(queued().map((r) => [(r.input as { type: string }).type, r.publish_at])).toEqual([
      ["news", "2026-12-21T22:00:00.000Z"],
      ["seo", "2026-12-23T22:00:00.000Z"],
      ["recipe", "2026-12-25T22:00:00.000Z"],
      ["seo", "2026-12-27T22:00:00.000Z"],
    ]);
    expect(run(id).note).toBe("4 posts queued");
    Object.assign(run(id), { status: "running" });
    await tick(id, d);
    expect(queued()).toHaveLength(4);
    // Another batch finds the week full.
    const again = addRun({ kind: "blog_week" });
    await tick(again, d);
    expect(queued()).toHaveLength(4);
    expect(run(again).note).toMatch(/Nothing to write/);
    // One more on request goes after them, as a draft.
    const one = addRun({ kind: "blog_week", input: { count: 1, draft: true }, trigger: "manual" });
    await tick(one, d);
    expect(queued().at(-1)).toMatchObject({ input: { draft: true }, publish_at: "2026-12-29T22:00:00.000Z", trigger: "manual" });
  });

  it("stops at the monthly limit, and without a key", async () => {
    addRun({ kind: "blog_post", status: "done", cost_usd: 12 } as Partial<Run>);
    addRun({ kind: "blog_post", status: "done", cost_usd: 9 } as Partial<Run>);
    addRun({ kind: "blog_post", status: "done", cost_usd: 50, created_at: "2026-11-30T12:00:00Z" } as Partial<Run>);
    const id = addRun({ kind: "blog_week" });
    expect(await tick(id, deps(fakeClaude({})))).toBe("failed:");
    expect(run(id).error).toMatch(/limit is reached: US\$21\.00 of US\$20/);
    db.rows("automation_schedules")[1].options = { monthlyBudgetUsd: 0 };
    const noKey = addRun({ kind: "seo_keywords" });
    expect(await tick(noKey, deps(null))).toBe("failed:");
    expect(run(noKey).error).toMatch(/No Anthropic API key/);
  });

  it("clears the website's cache when a post goes live, or waits when it was moved", async () => {
    const post = db.rows("blog_posts")[0];
    Object.assign(post, { published_at: "2026-12-22T22:00:00.000Z" });
    const id = addRun({ kind: "blog_live", post_id: 1 });
    expect(await tick(id, deps(null))).toBe("queued:");
    expect(run(id)).toMatchObject({ not_before: "2026-12-22T22:00:00.000Z", attempts: 0 });
    Object.assign(post, { published_at: NOW.toISOString() });
    expect(await tick(id, deps(null))).toBe("done:");
    expect(posted).toEqual([
      { url: "https://shop.example/api/revalidate", token: "token", body: '{"tags":["blog-posts"]}' },
    ]);
    Object.assign(post, { is_published: false });
    const draft = addRun({ kind: "blog_live", post_id: 1 });
    expect(await tick(draft, deps(null))).toBe("done:");
    expect(posted).toHaveLength(1);
  });

  it("pulls the week's keywords: trends, then Claude's pick of the new phrases", async () => {
    db.rows("seo_keywords").push(keyword("rice paper rolls", { keyword_group: "dish", priority: "P1" }) as unknown as Record<string, unknown>);
    const pickFirst = {
      picks: [
        { phrase: 1, category: "Food guides", season_start: "", season_end: "", needs_research: false, note: "what to put in" },
        { phrase: 50, category: "Recipes", season_start: "", season_end: "", needs_research: false, note: "" },
      ],
    };
    const claude = fakeClaude({ picks: [pickFirst] });
    const id = addRun({ kind: "seo_keywords" });
    expect(await tick(id, deps(claude))).toBe("running:pick");
    expect(db.rows("seo_trend_runs")).toMatchObject([{ origin: "schedule" }]);
    expect(db.rows("seo_trend_items").length).toBeGreaterThan(0);
    expect(db.rows("fb_trend_snapshots")).toMatchObject([{ origin: "edge" }]);
    expect(await tick(id, deps(claude))).toBe("done:pick");
    expect(db.rows("seo_keywords").at(-1)).toMatchObject({ keyword: "food hampers tasmania", target_page: "/news", source: "trend" });
    expect(run(id).note).toBe("1 keyword added: food hampers tasmania");
    // "bun cha recipe easy" competes with "bun cha recipe", so it was never offered.
    expect(JSON.stringify(claude.requests[0])).not.toContain("1. bun cha recipe easy");
  });

  it("keeps to our own and hotlinked photos without the R2 keys", async () => {
    const claude = fakeClaude({ plan: [plan("bun cha recipe")] });
    const id = addRun({ kind: "blog_post", input: { type: "recipe" }, publish_at: SLOT });
    const d = deps(claude, { upload: null });
    await tick(id, d);
    expect(await tick(id, d)).toBe("running:write");
    expect(run(id).state.photos.flatMap((g: { candidates: unknown[] }) => g.candidates)).toEqual([]);
  });
});
