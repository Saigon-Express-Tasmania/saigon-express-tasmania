#!/usr/bin/env node
/**
 * SEO keyword toolkit for Saigon Express Tasmania.
 *
 * Source of truth: docs/seo/keywords.csv (one keyword per row).
 * Generated report: docs/seo/KEYWORDS.md (rebuilt by `build`, and after any command that changes the CSV).
 *
 * Usage:
 *   node scripts/seo-keywords.mjs <command> [options]
 *   npm run seo:keywords -- <command> [options]
 *
 * Commands:
 *   stats                         Counts by group / priority, and how many keywords have search volume.
 *   export [--priority P1,P2] [--group dish,catering] [--lang en] [--out file.txt]
 *                                 Print keywords one per line, ready to paste into Google Ads Keyword Planner
 *                                 ("Get search volume and forecasts").
 *   import <planner.csv> [--add-new] [--reprioritise] [--p1 100] [--p2 20]
 *                                 Merge a Keyword Planner export (UTF-16 tab-separated or UTF-8 CSV) into the CSV:
 *                                 avg monthly searches, competition, top-of-page bids. --add-new also adds keyword
 *                                 ideas that are not in the list yet (group "unsorted"). --reprioritise re-ranks
 *                                 non-brand keywords by volume: >= p1 → P1, >= p2 → P2, else P3.
 *   volumes [--location Tasmania] [--add-new] [--reprioritise] [--p1 100] [--p2 20]
 *                                 The same as export + import, straight from the Google Ads API (setup: docs/seo/
 *                                 README.md). --location Australia counts the whole country. --add-new also adds
 *                                 Google's ideas for our website and P1 keywords.
 *   trends [--json] [--sources google_trends,wikipedia]
 *                                 What is being searched now: Google Ads, Search Console, Google Trends, search box
 *                                 suggestions, Wikipedia, YouTube and Pinterest. Sources without a key are skipped.
 *                                 A run with every source is saved in refs/seo-trends/ (<date>.json and latest.json),
 *                                 and, with SUPABASE_SERVICE_ROLE_KEY, uploaded to fb_trend_snapshots, where the admin's
 *                                 Facebook posts assistant and fbposter read it; its P1 phrases become the suggestion
 *                                 seeds of the marketing-trends function (fb_config.trend_keywords). --no-upload skips
 *                                 that. --json prints only the result, as JSON.
 *   discover [--add]              Read live menu items, catering products and store suburbs from Supabase and list
 *                                 the ones no keyword covers yet. --add appends them as P3 rows to review.
 *   audit [--limit 8]             For every static page (STATIC_PAGES in src/lib/seo-metadata.ts), store page
 *                                 (/stores/<slug>) and hand-written menu category, check its
 *                                 title and description in messages/{en,vi}.json → Metadata against the
 *                                 keywords targeted at that page: which appear, which strong P1 keywords are
 *                                 missing, and whether the title/description length suits Google results.
 *                                 Read-only: titles and descriptions are edited by hand.
 *   build                         Regenerate docs/seo/KEYWORDS.md from the CSV.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { googleAdsClient, MAX_IDEA_SEEDS } from "./lib/google-ads.mjs";
import { collectTrends } from "./lib/trend-sources.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CSV_PATH = path.join(root, "docs/seo/keywords.csv");
const REPORT_PATH = path.join(root, "docs/seo/KEYWORDS.md");
const SEO_METADATA_PATH = path.join(root, "src/lib/seo-metadata.ts");
const TRENDS_DIR = path.join(root, "refs/seo-trends");

const COLUMNS = [
  "keyword",
  "language",
  "group",
  "category",
  "priority",
  "target_page",
  "notes",
  "avg_monthly_searches",
  "competition",
  "cpc_low_aud",
  "cpc_high_aud",
  "volume_updated",
];

const PRIORITIES = ["P1", "P2", "P3"];
const GROUP_ORDER = [
  "brand",
  "cuisine",
  "dish",
  "location",
  "catering",
  "wholesale",
  "franchise",
  "modifier",
  "question",
  "blog",
  "vietnamese",
  "unsorted",
];
const GROUP_TITLES = {
  brand: "Brand and navigational",
  cuisine: "Core cuisine",
  dish: "Menu and dish",
  location: "Locations",
  catering: "Catering",
  wholesale: "Wholesale",
  franchise: "Franchise",
  modifier: "Ordering, delivery, dietary and occasion modifiers",
  question: "Long-tail and question (blog / FAQ)",
  blog: "Blog topics: recipes, guides, seasonal (scripts/generate-blog-post.mjs)",
  vietnamese: "Vietnamese-language",
  unsorted: "Unsorted (new ideas to review)",
};


// ---------------------------------------------------------------------------
// CSV helpers
// ---------------------------------------------------------------------------

function parseDelimited(text, delimiter = ",") {
  const rows = [];
  let row = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field !== "" || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

function csvEscape(value) {
  const s = value == null ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function readKeywords() {
  if (!fs.existsSync(CSV_PATH)) throw new Error(`Missing ${path.relative(root, CSV_PATH)}`);
  const [header, ...rows] = parseDelimited(fs.readFileSync(CSV_PATH, "utf8").replace(/^﻿/, ""));
  // _order keeps the curated CSV order as the tie-breaker when volumes are equal or unknown.
  return rows.map((cells, order) => ({
    ...Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()])),
    _order: order,
  }));
}

function writeKeywords(rows) {
  const lines = [COLUMNS.join(",")];
  for (const row of rows) lines.push(COLUMNS.map((c) => csvEscape(row[c] ?? "")).join(","));
  fs.writeFileSync(CSV_PATH, `${lines.join("\n")}\n`, "utf8");
}

/** Today as YYYY-MM-DD in local time (toISOString would give the UTC date). */
function localDate() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function normaliseKeyword(keyword) {
  return keyword.toLowerCase().replace(/\s+/g, " ").trim();
}

/** "vietnamese bánh mì" → "vietnamese banh mi" (Australians mostly search without accents). */
function stripAccents(text) {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D");
}

// ---------------------------------------------------------------------------
// Volume helpers (Keyword Planner gives exact numbers or ranges like "1K – 10K")
// ---------------------------------------------------------------------------

function parseCount(token) {
  const m = token.trim().toUpperCase().replace(/,/g, "").match(/^([\d.]+)\s*([KM]?)$/);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2] === "K" ? n * 1_000 : m[2] === "M" ? n * 1_000_000 : n;
}

/** Normalises a volume cell to "1300" or "1000-10000"; returns "" when unknown. */
function normaliseVolume(raw) {
  const value = (raw ?? "").trim();
  if (!value || value === "--") return "";
  const parts = value.split(/\s*[–—-]\s*/);
  if (parts.length === 2) {
    const [lo, hi] = parts.map(parseCount);
    if (lo != null && hi != null) return `${lo}-${hi}`;
  }
  const n = parseCount(value);
  return n == null ? "" : String(n);
}

/** Conservative numeric volume for sorting / ranking (lower bound of a range). */
function volumeValue(row) {
  const v = row.avg_monthly_searches;
  if (!v) return -1;
  const [lo] = v.split("-").map(Number);
  return Number.isFinite(lo) ? lo : -1;
}

function priorityRank(p) {
  const i = PRIORITIES.indexOf(p);
  return i === -1 ? PRIORITIES.length : i;
}

function sortRows(rows) {
  return [...rows].sort(
    (a, b) =>
      priorityRank(a.priority) - priorityRank(b.priority) ||
      volumeValue(b) - volumeValue(a) ||
      (a._order ?? Infinity) - (b._order ?? Infinity),
  );
}

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--")) {
      const [key, inline] = arg.slice(2).split("=");
      if (inline !== undefined) flags[key] = inline;
      else if (argv[i + 1] && !argv[i + 1].startsWith("--")) flags[key] = argv[++i];
      else flags[key] = true;
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

const listFlag = (value) =>
  typeof value === "string" ? value.split(",").map((s) => s.trim()).filter(Boolean) : null;

function filterRows(rows, flags) {
  const priorities = listFlag(flags.priority)?.map((p) => p.toUpperCase());
  const groups = listFlag(flags.group);
  const langs = listFlag(flags.lang);
  return rows.filter(
    (r) =>
      (!priorities || priorities.includes(r.priority)) &&
      (!groups || groups.includes(r.group)) &&
      (!langs || langs.includes(r.language)),
  );
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function cmdStats() {
  const rows = readKeywords();
  const table = {};
  for (const r of rows) {
    table[r.group] ??= { P1: 0, P2: 0, P3: 0, withVolume: 0, total: 0 };
    table[r.group][r.priority] = (table[r.group][r.priority] ?? 0) + 1;
    table[r.group].total++;
    if (r.avg_monthly_searches) table[r.group].withVolume++;
  }
  console.table(table);
  const dated = rows.map((r) => r.volume_updated).filter(Boolean).sort();
  console.log(
    `${rows.length} keywords. Search volume known for ${rows.filter((r) => r.avg_monthly_searches).length}.` +
      (dated.length ? ` Oldest volume update: ${dated[0]}, newest: ${dated.at(-1)}.` : " No volumes imported yet."),
  );
}

function cmdExport(flags) {
  const rows = filterRows(readKeywords(), flags);
  const text = `${rows.map((r) => r.keyword).join("\n")}\n`;
  if (typeof flags.out === "string") {
    fs.writeFileSync(path.resolve(flags.out), text, "utf8");
    console.error(`${rows.length} keywords written to ${flags.out}`);
  } else {
    process.stdout.write(text);
  }
}

function readPlannerFile(file) {
  const buf = fs.readFileSync(file);
  let text;
  if (buf[0] === 0xff && buf[1] === 0xfe) text = buf.subarray(2).toString("utf16le");
  else if (buf[0] === 0xfe && buf[1] === 0xff) throw new Error("UTF-16 BE files are not supported; re-save as UTF-8.");
  else text = buf.toString("utf8").replace(/^﻿/, "");

  const lines = text.split(/\r?\n/);
  const headerIndex = lines.findIndex((l) => /^"?keyword"?[\t,]/i.test(l.trim()));
  if (headerIndex === -1) throw new Error(`No "Keyword" header row found in ${file}`);
  const delimiter = lines[headerIndex].includes("\t") ? "\t" : ",";
  const [header, ...rows] = parseDelimited(lines.slice(headerIndex).join("\n"), delimiter);
  const h = header.map((c) => c.trim().toLowerCase());
  const col = (pred) => h.findIndex(pred);
  const idx = {
    keyword: col((c) => c === "keyword"),
    volume: col((c) => c.startsWith("avg. monthly searches") || c.startsWith("avg monthly searches")),
    competition: col((c) => c === "competition"),
    bidLow: col((c) => c.startsWith("top of page bid (low")),
    bidHigh: col((c) => c.startsWith("top of page bid (high")),
  };
  if (idx.keyword === -1 || idx.volume === -1) {
    throw new Error(`Expected "Keyword" and "Avg. monthly searches" columns, got: ${header.join(" | ")}`);
  }
  const cell = (r, i) => (i === -1 ? "" : (r[i] ?? "").trim());
  return rows
    .map((r) => ({
      keyword: normaliseKeyword(cell(r, idx.keyword)),
      volume: normaliseVolume(cell(r, idx.volume)),
      competition: cell(r, idx.competition),
      bidLow: cell(r, idx.bidLow).replace(/[^\d.]/g, ""),
      bidHigh: cell(r, idx.bidHigh).replace(/[^\d.]/g, ""),
    }))
    .filter((r) => r.keyword);
}

function priorityForVolume(volume, p1, p2) {
  if (volume < 0) return null;
  if (volume >= p1) return "P1";
  if (volume >= p2) return "P2";
  return "P3";
}

/** Writes planner figures into the CSV. `keyword` of each planner row is already normalised. */
function mergeVolumes(planner, flags) {
  const rows = readKeywords();
  const byKeyword = new Map(rows.map((r) => [normaliseKeyword(r.keyword), r]));
  const today = localDate();
  const p1 = Number(flags.p1 ?? 100);
  const p2 = Number(flags.p2 ?? 20);

  let updated = 0;
  let added = 0;
  let reprioritised = 0;
  for (const p of planner) {
    let row = byKeyword.get(p.keyword) ?? byKeyword.get(stripAccents(p.keyword));
    if (!row) {
      if (!flags["add-new"]) continue;
      row = {
        keyword: p.keyword,
        language: /[^\x00-\x7F]/.test(p.keyword) ? "vi" : "en",
        group: "unsorted",
        category: "planner idea",
        priority: "P3",
        target_page: "",
        notes: `added from Keyword Planner ${today}`,
      };
      rows.push(row);
      byKeyword.set(p.keyword, row);
      added++;
    } else {
      updated++;
    }
    row.avg_monthly_searches = p.volume;
    row.competition = p.competition;
    row.cpc_low_aud = p.bidLow;
    row.cpc_high_aud = p.bidHigh;
    row.volume_updated = today;

    if (flags.reprioritise && row.group !== "brand") {
      const next = priorityForVolume(volumeValue(row), p1, p2);
      if (next && next !== row.priority) {
        row.priority = next;
        reprioritised++;
      }
    }
  }
  writeKeywords(rows);
  console.log(
    `Imported ${planner.length} planner rows: ${updated} keywords updated, ${added} added, ${reprioritised} re-prioritised.`,
  );
  const missing = rows.filter((r) => !r.avg_monthly_searches).length;
  if (missing) console.log(`${missing} keywords still have no volume (not in this export).`);
  cmdBuild();
}

function cmdImport(positional, flags) {
  const file = positional[0];
  if (!file) throw new Error("Usage: import <keyword-planner-export.csv> [--add-new] [--reprioritise]");
  mergeVolumes(readPlannerFile(path.resolve(file)), flags);
}

/** Our own P1 search phrases, taking one from each category in turn so that no dish fills the list. */
function seedKeywords(rows) {
  const categories = new Map();
  for (const r of rows) {
    if (r.priority !== "P1" || r.language !== "en" || !["dish", "cuisine", "catering"].includes(r.group)) continue;
    if (/[^\x00-\x7F]/.test(r.keyword)) continue;
    const key = `${r.group}/${r.category}`;
    if (!categories.has(key)) categories.set(key, []);
    categories.get(key).push(r.keyword);
  }
  const lists = [...categories.values()];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, i) => lists.map((list) => list[i]).filter(Boolean)).flat();
}

/** Google Ads refuses symbols, more than 10 words and more than 80 characters. */
const adsAccepts = (keyword) =>
  /^[\p{L}\p{M}\p{N} .'&/+-]+$/u.test(keyword) && keyword.length <= 80 && keyword.split(" ").length <= 10;

async function cmdVolumes(flags) {
  loadScriptEnv();
  const ads = googleAdsClient(process.env, { root });
  if (!ads) {
    throw new Error(
      "Google Ads is not set up: add GOOGLE_SERVICE_ACCOUNT_FILE and GOOGLE_ADS_CUSTOMER_ID to .env.local " +
        '(steps in docs/seo/README.md, "Connect Google Ads and Search Console"). ' +
        "Until then, use export and import with Keyword Planner.",
    );
  }
  const rows = readKeywords();
  const keywords = [...new Set(rows.map((r) => normaliseKeyword(r.keyword)))];
  const accepted = keywords.filter(adsAccepts);
  if (accepted.length < keywords.length) {
    console.log(`Not asked (Google Ads refuses them): ${keywords.filter((k) => !adsAccepts(k)).join(", ")}`);
  }

  const locationName = typeof flags.location === "string" ? flags.location : "Tasmania";
  const location = await ads.location(locationName);
  const currency = await ads.currency();
  const results = await ads.volumes(accepted, location);

  // Google answers close variants ("roll" / "rolls") once. Every keyword of ours it covers gets the figures.
  const planner = new Map();
  for (const result of results) {
    for (const text of [result.keyword, ...result.variants]) {
      const keyword = normaliseKeyword(text);
      if (accepted.includes(keyword)) planner.set(keyword, { ...result, keyword });
    }
  }
  if (flags["add-new"]) {
    const requests = [{ site: "saigonexpress.com.au" }, { keywords: seedKeywords(rows).slice(0, MAX_IDEA_SEEDS) }];
    for (const request of requests) {
      for (const idea of await ads.ideas({ ...request, location, limit: 200 })) {
        const keyword = normaliseKeyword(idea.keyword);
        if (!planner.has(keyword) && Number(idea.volume) > 0) planner.set(keyword, { ...idea, keyword });
      }
    }
  }
  if (!planner.size) throw new Error("Google Ads returned no figures for these keywords. Nothing was changed.");

  const found = [...planner.values()];
  if (currency !== "AUD") {
    console.log(`The account's currency is ${currency || "unknown"}, not AUD, so the bid columns are left empty.`);
    for (const row of found) row.bidLow = row.bidHigh = "";
  }
  console.log(`Google Ads figures for ${locationName}, average of the last 12 months.`);
  mergeVolumes(found, flags);
}

async function cmdTrends(flags) {
  loadScriptEnv();
  // With --json, stdout is only the JSON.
  const say = (text) => (flags.json ? console.error(text) : console.log(text));
  const names = listFlag(flags.sources);
  const seeds = seedKeywords(readKeywords());
  const trends = await collectTrends({
    names: names ?? undefined,
    root,
    seeds,
    log: (name, r) => say(`${name}: ${r.status === "ok" ? `${r.count} found` : `${r.status}, ${r.message}`}`),
  });
  if (!trends.items.length) throw new Error("No source returned anything. Nothing was saved.");

  if (!names) {
    fs.mkdirSync(TRENDS_DIR, { recursive: true });
    const text = `${JSON.stringify(trends, null, 2)}\n`;
    for (const name of [localDate(), "latest"]) {
      const file = path.join(TRENDS_DIR, `${name}.json`);
      // Written under another name first, so a reader never sees half a file.
      fs.writeFileSync(`${file}.tmp`, text, "utf8");
      fs.renameSync(`${file}.tmp`, file);
    }
    say(`Saved ${trends.items.length} items in ${path.relative(root, path.join(TRENDS_DIR, "latest.json"))}.`);
    if (!flags["no-upload"]) await uploadTrends(trends, seeds, say);
  }
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(trends)}\n`);
    return;
  }
  for (const name of Object.keys(trends.sources)) {
    const items = trends.items.filter((i) => i.source === name);
    if (!items.length) continue;
    console.log(`\n${name}`);
    for (const i of items.slice(0, 15)) {
      const volume = i.volume == null ? "" : `  ${i.volume} a ${i.period}`.replace(/a (\d|since)/, "in $1");
      const growth = i.growth == null ? "" : `  ${i.growth > 0 ? "+" : ""}${i.growth}%`;
      console.log(`  [${i.region}] ${i.term}${volume}${growth}${i.note ? `  (${i.note})` : ""}`);
    }
  }
}

/** The most suggestion seeds the marketing-trends function uses (parseSeeds in _shared/trends/free-sources.ts). */
const MAX_TREND_SEEDS = 40;

/**
 * Uploads a full run to the database, where the admin's Facebook posts assistant and fbposter read
 * it, and makes our P1 phrases the suggestion seeds of the marketing-trends function. Needs the
 * service-role key; without it, only the files are written.
 */
async function uploadTrends(trends, seeds, say) {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    say("Not uploaded to the database: set SUPABASE_SERVICE_ROLE_KEY in .env.local to share the trends with the admin.");
    return;
  }
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const snapshot = await supabase.from("fb_trend_snapshots").insert({
    generated_at: trends.generated_at,
    origin: "keyword-tool",
    sources: trends.sources,
    items: trends.items,
  });
  if (snapshot.error) throw new Error(`Saved the files, but could not upload the trends: ${snapshot.error.message}`);
  const phrases = [...new Set(seeds.map((seed) => seed.toLowerCase()))].slice(0, MAX_TREND_SEEDS);
  if (phrases.length) {
    const config = await supabase
      .from("fb_config")
      .upsert({ key: "trend_keywords", value: phrases.join("\n"), updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (config.error) throw new Error(`Uploaded the trends, but could not save the trend keywords: ${config.error.message}`);
  }
  say(`Uploaded the trends to the database${phrases.length ? `, with ${phrases.length} trend keywords` : ""}.`);
}

async function cmdDiscover(flags) {
  loadScriptEnv();
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL;
  const key =
    process.env.SUPABASE_ANON_KEY ??
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ??
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY;
  if (!url || !key) {
    throw new Error("Missing Supabase credentials (NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY).");
  }
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(url, key);

  const [products, stores] = await Promise.all([
    supabase
      .from("products")
      .select("name, category, product_type")
      .in("product_type", ["alacarte", "catering"])
      .eq("is_available", true)
      .eq("is_published", true),
    supabase.from("store_locations").select("name, suburb").eq("is_active", true),
  ]);
  if (products.error) throw new Error(`products query failed: ${products.error.message}`);
  if (stores.error) throw new Error(`store_locations query failed: ${stores.error.message}`);

  const rows = readKeywords();
  const known = new Set(rows.flatMap((r) => [normaliseKeyword(r.keyword), stripAccents(normaliseKeyword(r.keyword))]));
  const covered = (kw) => known.has(kw) || [...known].some((k) => k.includes(kw));

  const candidates = new Map();
  const propose = (keyword, group, category, target, notes) => {
    const kw = stripAccents(normaliseKeyword(keyword));
    if (kw.length < 4 || covered(kw) || candidates.has(kw)) return;
    candidates.set(kw, { keyword: kw, group, category, target, notes });
  };

  for (const p of products.data ?? []) {
    const name = p.name
      .replace(/^\d+\s*x\s*/i, "")
      .replace(/\([^)]*\)/g, "")
      .replace(/\b(add-on|combo)\b/gi, "")
      .replace(/&/g, " and ")
      .replace(/[,/]/g, " ")
      .replace(/-/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    if (!name) continue;
    if (p.product_type === "alacarte") propose(name, "dish", p.category ?? "menu", "/menu/[item]", `menu item: ${p.name}`);
    else propose(name, "catering", p.category ?? "catering", "/catering/[item]", `catering product: ${p.name}`);
  }
  for (const s of stores.data ?? []) {
    const suburb = (s.suburb ?? "").toLowerCase();
    if (!suburb) continue;
    for (const kw of [`vietnamese restaurant ${suburb}`, `takeaway ${suburb}`, `pho ${suburb}`, `banh mi ${suburb}`]) {
      propose(kw, "location", s.name, "/stores", `store: ${s.name}`);
    }
  }

  const list = [...candidates.values()];
  if (!list.length) {
    console.log("Every live menu item, catering product and store suburb is already covered.");
    return;
  }
  console.log(`${list.length} uncovered keyword candidates:`);
  for (const c of list) console.log(`  [${c.group}] ${c.keyword}  (${c.notes})`);

  if (flags.add) {
    const today = localDate();
    for (const c of list) {
      rows.push({
        keyword: c.keyword,
        language: "en",
        group: c.group,
        category: c.category,
        priority: "P3",
        target_page: c.target,
        notes: `discovered ${today}; ${c.notes}`,
      });
    }
    writeKeywords(rows);
    console.log(`Added ${list.length} rows as P3. Review them, then run Keyword Planner on them.`);
    cmdBuild();
  } else {
    console.log("Run again with --add to append them to docs/seo/keywords.csv.");
  }
}

function loadScriptEnv() {
  for (const file of [".env.local", ".env", "admin/.env"]) loadEnvFile(path.join(root, file));
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

// ---------------------------------------------------------------------------
// Page copy audit (titles / descriptions live in messages/{locale}.json → Metadata.pages)
// ---------------------------------------------------------------------------

/** `key: { path: "/menu", ... }` entries of STATIC_PAGES in seo-metadata.ts → { "/menu": "menu" }. */
function readStaticPages() {
  const source = fs.readFileSync(SEO_METADATA_PATH, "utf8");
  const block = source.match(/const STATIC_PAGES = \{([\s\S]*?)\n\}/)?.[1];
  if (!block) throw new Error("STATIC_PAGES not found in src/lib/seo-metadata.ts");
  return Object.fromEntries([...block.matchAll(/^\s*(\w+):\s*\{\s*path:\s*"([^"]+)"/gm)].map((m) => [m[2], m[1]]));
}

function readPageCopy(locale) {
  const file = path.join(root, `messages/${locale}.json`);
  const messages = JSON.parse(fs.readFileSync(file, "utf8"));
  return messages.Metadata ?? {};
}

/** `key: "northHobart", slug: "north-hobart"` pairs in store-pages.ts → { "north-hobart": "northHobart" }. */
function readStorePages() {
  const source = fs.readFileSync(path.join(root, "src/lib/store-pages.ts"), "utf8");
  return Object.fromEntries(
    [...source.matchAll(/key:\s*"(\w+)",\s*slug:\s*"([^"]+)"/g)].map((m) => [m[2], m[1]]),
  );
}

/** Same as `seoSlug` in src/lib/seo-metadata.ts: "Bánh Mì" → "banh-mi". */
function categorySlug(alias) {
  return stripAccents(decodeURIComponent(alias.replace(/\+/g, " ")).toLowerCase())
    .replace(/đ/g, "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Where a target page's title and description live in the messages file:
 *   /menu                    → Metadata.pages.menu
 *   /stores/north-hobart     → Metadata.store.northHobart
 *   /menu?category=banh-mi   → Metadata.category.menu.overrides.banh-mi
 * Returns null for pages whose copy is not hand-written (item pages, and
 * categories that use the title template).
 */
function resolveCopy(pagePath, metadata, staticPages, storePages) {
  const staticKey = staticPages[pagePath];
  if (staticKey) {
    return {
      where: `Metadata.pages.${staticKey}`,
      page: metadata.pages?.[staticKey],
      isHome: staticKey === "home",
    };
  }
  const storeSlug = pagePath.match(/^\/stores\/([^/?]+)$/)?.[1];
  if (storeSlug && storePages[storeSlug]) {
    const key = storePages[storeSlug];
    return { where: `Metadata.store.${key}`, page: metadata.store?.[key] };
  }
  const category = pagePath.match(/^(\/[^?]+)\?category=(.+)$/);
  const catalogKey = category && staticPages[category[1]];
  if (catalogKey) {
    const slug = categorySlug(category[2]);
    const page = metadata.category?.[catalogKey]?.overrides?.[slug];
    if (page) return { where: `Metadata.category.${catalogKey}.overrides.${slug}`, page };
  }
  return null;
}

const fold = (text) => stripAccents(text.toLowerCase());

/** "exact" = the phrase appears as written; "words" = every word appears somewhere; "" = missing. */
function matchKind(keyword, copy) {
  const k = fold(keyword);
  const c = fold(copy);
  if (c.includes(k)) return "exact";
  const words = k.split(" ").filter((w) => w.length > 2 && !["near", "me", "the", "and", "for"].includes(w));
  return words.length && words.every((w) => new RegExp(`\\b${w}`).test(c)) ? "words" : "";
}

function cmdAudit(flags) {
  const rows = readKeywords();
  const staticPages = readStaticPages();
  const storePages = readStorePages();
  const copy = { en: readPageCopy("en"), vi: readPageCopy("vi") };
  const limit = Number(flags.limit ?? 8);
  const brandSuffix = " | Saigon Express Tasmania";

  // Group keywords by (locale, static page key). "/vi/menu" → vi + "/menu".
  const targets = new Map();
  const dynamic = new Set();
  for (const r of rows) {
    if (!r.target_page) continue;
    const isVi = r.target_page === "/vi" || r.target_page.startsWith("/vi/");
    const locale = isVi ? "vi" : "en";
    const pagePath = isVi ? r.target_page.slice(3) || "/" : r.target_page;
    const resolved = resolveCopy(pagePath, copy[locale], staticPages, storePages);
    if (!resolved) {
      dynamic.add(r.target_page);
      continue;
    }
    const id = `${locale}:${pagePath}`;
    if (!targets.has(id)) targets.set(id, { locale, pagePath, ...resolved, rows: [] });
    targets.get(id).rows.push(r);
  }

  for (const t of [...targets.values()].sort((a, b) => a.locale.localeCompare(b.locale))) {
    const page = t.page;
    const label = `${t.locale === "vi" ? "/vi" : ""}${t.pagePath === "/" && t.locale === "vi" ? "" : t.pagePath}`;
    console.log(`\n=== ${label} (${t.where}, ${t.locale}) ===`);
    if (!page) {
      console.log("  No title/description in messages file.");
      continue;
    }
    const fullTitle = t.isHome ? page.title : `${page.title}${brandSuffix}`;
    console.log(`  Title (${fullTitle.length} chars${fullTitle.length > 60 ? ", over 60: may be cut off in Google" : ""}): ${fullTitle}`);
    const d = page.description ?? "";
    const dNote = d.length > 160 ? ", over 160: may be cut off" : d.length < 70 ? ", under 70: too short" : "";
    console.log(`  Description (${d.length} chars${dNote}): ${d}`);

    const text = `${page.title} ${d}`;
    const ranked = sortRows(t.rows).filter((r) => r.priority !== "P3");
    const exact = ranked.filter((r) => matchKind(r.keyword, text) === "exact");
    const words = ranked.filter((r) => matchKind(r.keyword, text) === "words");
    const missing = ranked.filter((r) => !matchKind(r.keyword, text));
    console.log(`  P1/P2 keywords: ${exact.length} exact, ${words.length} all words present, ${missing.length} missing`);
    for (const r of exact.slice(0, limit)) console.log(`    ✓ ${r.priority} ${r.keyword}`);
    for (const r of words.slice(0, limit)) console.log(`    ~ ${r.priority} ${r.keyword}`);
    const topMissing = missing.filter((r) => r.priority === "P1").slice(0, limit);
    if (topMissing.length) {
      console.log("  Strongest P1 keywords missing (work the top one or two into the title or description):");
      for (const r of topMissing) {
        console.log(`    ✗ ${r.keyword}${r.avg_monthly_searches ? ` (${r.avg_monthly_searches}/mo)` : ""}`);
      }
    }
  }

  if (dynamic.size) {
    console.log(
      `\nNot audited (data-driven, or a category that uses the title template): ${[...dynamic].sort().join(", ")}.` +
        "\nMenu/catering item titles come from product names in Supabase; check those pages in Search Console.",
    );
  }
  console.log(
    "\nEdit titles and descriptions in messages/en.json and messages/vi.json → Metadata.pages (static pages)," +
      "\nMetadata.store (store pages) and Metadata.category.<page>.overrides (menu categories).",
  );
}

// ---------------------------------------------------------------------------
// Markdown report
// ---------------------------------------------------------------------------

function mdCell(value) {
  return String(value ?? "").replace(/\|/g, "\\|") || "";
}

function cmdBuild() {
  const rows = readKeywords();
  const groups = [...new Set([...GROUP_ORDER, ...rows.map((r) => r.group)])].filter((g) =>
    rows.some((r) => r.group === g),
  );
  const withVolume = rows.filter((r) => r.avg_monthly_searches).length;
  const out = [];
  out.push("# SEO keyword list (generated)");
  out.push("");
  out.push(
    "<!-- Generated by `node scripts/seo-keywords.mjs build` from docs/seo/keywords.csv. Do not edit by hand: edit the CSV. -->",
  );
  out.push("");
  out.push(
    `${rows.length} keywords; search volume known for ${withVolume}. Sorted by priority, then monthly searches. See [README.md](README.md) for how to use and update this list.`,
  );
  out.push("");
  out.push("| Group | P1 | P2 | P3 | Total |");
  out.push("| --- | ---: | ---: | ---: | ---: |");
  for (const g of groups) {
    const gr = rows.filter((r) => r.group === g);
    const n = (p) => gr.filter((r) => r.priority === p).length;
    out.push(`| [${GROUP_TITLES[g] ?? g}](#${g}) | ${n("P1")} | ${n("P2")} | ${n("P3")} | ${gr.length} |`);
  }
  for (const g of groups) {
    out.push("");
    out.push(`<a id="${g}"></a>`);
    out.push(`## ${GROUP_TITLES[g] ?? g}`);
    out.push("");
    const isVi = g === "vietnamese";
    out.push(
      `| Keyword | Category | Priority | Target page | Monthly searches | Competition | ${isVi ? "Meaning" : "Notes"} |`,
    );
    out.push("| --- | --- | --- | --- | ---: | --- | --- |");
    for (const r of sortRows(rows.filter((x) => x.group === g))) {
      out.push(
        `| ${mdCell(r.keyword)} | ${mdCell(r.category)} | ${mdCell(r.priority)} | ${mdCell(r.target_page)} | ${mdCell(
          r.avg_monthly_searches,
        )} | ${mdCell(r.competition)} | ${mdCell(r.notes)} |`,
      );
    }
  }
  fs.writeFileSync(REPORT_PATH, `${out.join("\n")}\n`, "utf8");
  console.log(`Rebuilt ${path.relative(root, REPORT_PATH)} (${rows.length} keywords).`);
}

// ---------------------------------------------------------------------------

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, flags } = parseArgs(rest);
  switch (command) {
    case "stats":
      return cmdStats();
    case "export":
      return cmdExport(flags);
    case "import":
      return cmdImport(positional, flags);
    case "volumes":
      return cmdVolumes(flags);
    case "trends":
      return cmdTrends(flags);
    case "discover":
      return cmdDiscover(flags);
    case "audit":
      return cmdAudit(flags);
    case "build":
      return cmdBuild();
    default: {
      const doc = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").match(/\/\*\*([\s\S]*?)\*\//)?.[1] ?? "";
      console.log(doc.replace(/^ \* ?/gm, "").trim());
      if (command && command !== "help") process.exitCode = 1;
    }
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
