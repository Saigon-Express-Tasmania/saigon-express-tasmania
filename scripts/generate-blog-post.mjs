#!/usr/bin/env node
/**
 * Writes blog posts for /news with Claude, illustrates them with photos of our own products and free
 * stock photos (Pexels, Unsplash, Pixabay, Openverse, Wikimedia Commons — no AI images) and saves them
 * to Supabase. It doesn't clear the site's blog cache, so a published post shows on the site once
 * that is done: `npm run cache:revalidate -- blog-posts`, or from the admin.
 *
 * Each run first pulls the latest keywords (`npm run seo:keywords -- discover --add`): live menu items,
 * catering products and store suburbs that no keyword covers yet are added to docs/seo/keywords.csv
 * as P3 rows to review. Skip it with --skip-keywords.
 *
 * Usage (run from the repo root):
 *   npm run blog:generate -- [options]
 *   node scripts/generate-blog-post.mjs [command] [options]
 *
 * Commands:
 *   (none)        Generate and publish post(s). See options.
 *   topics        Show what each type will pick from next: unused /news keywords, in-season first. No API calls.
 *   ping          Send a one-line request to check ANTHROPIC_API_KEY and the model.
 *
 * Options:
 *   --type auto|seo|recipe|news   What to write (default auto: the next type after the last generated post).
 *                                 seo = a /news keyword from docs/seo/keywords.csv (any category but Recipes);
 *                                 recipe = a Recipes keyword from that list, or a dish the writer picks when none suit;
 *                                 news = recent Australian food news found with web search.
 *   --keyword "what is pho"       Target this keyword (implies --type recipe for a Recipes keyword, else seo).
 *   --topic "free text"           Steer the subject, e.g. "Christmas catering ideas" or "mango season".
 *   --count N                     Posts to write in this run (default 1).
 *   --draft                       Save with is_published=false (review and publish in the admin).
 *   --dry-run                     Don't upload or save; only write the preview to refs/blog-generator/.
 *   --research                    Use web search for seo and recipe posts too (always on for news).
 *   --photos auto|catalogue|pexels|unsplash|pixabay|openverse|wikimedia
 *                                 Photo sources (default auto: every one that has a key; comma-separate to
 *                                 combine, e.g. --photos catalogue,wikimedia). catalogue = photos of our own
 *                                 menu items, catering packs and wholesale products, which the planner picks
 *                                 from the published products in Supabase; the caption links the product.
 *   --skip-keywords               Don't pull the latest keywords first.
 *   --model claude-opus-5-5       Claude model (default claude-opus-5-5).
 *   --publish-at 2027-01-10T08:00:00+11:00    Publish date (default now). A future date schedules the post.
 *   --site-url https://...        The site's address, used to recognise internal links and print post URLs
 *                                 (default: the site_url setting in Supabase).
 *
 * Topics: add a row to docs/seo/keywords.csv with target_page "/news" (group "blog" for new topics,
 * category "Recipes" for recipes). Two conventions in its notes column:
 *   season Nov-Dec   only offered in those months (Hobart time), and ahead of other topics then
 *   research         the post gets a web search for current facts (events, dates, places) first
 * A keyword counts as used once a generated post targets it (reference.generated.keyword).
 *
 * Env (.env.local; admin/.env.local is read too for the R2 keys):
 *   ANTHROPIC_API_KEY, SUPABASE_SERVICE_ROLE_KEY, NEXT_PUBLIC_SUPABASE_URL
 *   PEXELS_API_KEY, UNSPLASH_ACCESS_KEY, UNSPLASH_APP_NAME, PIXABAY_API_KEY (optional; a library without
 *   its key is skipped; Openverse and Wikimedia Commons need none)
 *   VITE_R2_* (or R2_*) for copying photos into the post's folder on the CDN (every source but Unsplash)
 *
 * Output: refs/blog-generator/<timestamp>-<slug>.html (preview) and .json (everything the run produced,
 * including token usage and the estimated cost).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createClient } from "@supabase/supabase-js";

import { DEFAULT_MODEL, createBlogWriter, createUsage, estimateCostUsd } from "./lib/blog-ai.mjs";
import { markdownToArticleHtml, normaliseLink, previewDocument, seoSlug, wordCount } from "./lib/blog-html.mjs";
import {
  availableProviders,
  catalogueCandidates,
  catalogueIndex,
  catalogueLine,
  describeCandidate,
  materializePhoto,
  photoCreditHtml,
  searchPhotos,
} from "./lib/stock-photos.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG_DIR = path.join(root, "refs/blog-generator");
const BRIEF_PATH = path.join(root, "scripts/blog-brand-brief.md");
const CSV_PATH = path.join(root, "docs/seo/keywords.csv");
const TYPES = ["seo", "recipe", "news"];
const BOOLEAN_FLAGS = new Set(["draft", "dry-run", "research", "skip-keywords", "help"]);

const STATIC_LINKS = [
  ["/menu", "Full menu: order online for pickup or delivery"],
  ["/catering", "Catering: office lunches, party platters, bánh mì and rice paper roll boxes"],
  ["/wholesale", "Wholesale for cafés, restaurants and retailers"],
  ["/stores", "All store locations"],
  ["/promotions", "Lunch deals and meal deals"],
  ["/nutrition", "Nutrition and allergen information"],
  ["/faq", "Frequently asked questions"],
  ["/get-the-app", "The Saigon Express app"],
  ["/our-story", "Our story"],
  ["/franchise", "Franchise opportunities"],
  ["/contact", "Contact us"],
  ["/news", "All news and articles"],
  ["/", "Home page"],
];

// ---------------------------------------------------------------------------
// Env, args, CSV
// ---------------------------------------------------------------------------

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
    // An empty value (a key not filled in yet) counts as unset.
    if (process.env[key] === undefined && value !== "") process.env[key] = value;
  }
}

function parseArgs(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (inline !== undefined) flags[name] = inline;
    else if (!BOOLEAN_FLAGS.has(name) && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) flags[name] = argv[++i];
    else flags[name] = true;
  }
  return { command: positional[0] ?? "generate", flags };
}

/** Same parser as scripts/seo-keywords.mjs. */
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

function readKeywords() {
  const [header, ...rows] = parseDelimited(fs.readFileSync(CSV_PATH, "utf8").replace(/^﻿/, ""));
  return rows.map((cells, order) => ({
    ...Object.fromEntries(header.map((h, i) => [h, (cells[i] ?? "").trim()])),
    _order: order,
  }));
}

/** Lowercase, accents removed ("Thịt kho" = "thit kho"), single spaces. */
const normKeyword = (k) =>
  String(k ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
const PRIORITY_RANK = { P1: 0, P2: 1, P3: 2 };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const RECIPE_CATEGORY = "Recipes";

/**
 * Blog topics carry two conventions in the keyword's `notes` column:
 *   "season Nov-Dec" (or "season Jan") → only written in those months (Hobart time), and first in line then;
 *   "research"                         → the post gets a web search for current facts before it is written.
 */
function seasonOf(row) {
  const m = String(row?.notes ?? "").match(/\bseason\s+([a-z]{3})[a-z]*(?:\s*[-–]\s*([a-z]{3})[a-z]*)?/i);
  if (!m) return null;
  const from = MONTHS.indexOf(m[1].toLowerCase());
  const to = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) : from;
  if (from === -1 || to === -1) return null;
  return { from, to, label: from === to ? m[1] : `${m[1]}-${m[2]}` };
}

function inSeason(season, month) {
  if (!season) return null;
  return season.from <= season.to
    ? month >= season.from && month <= season.to
    : month >= season.from || month <= season.to;
}

function hobartMonth(date) {
  return Number(new Intl.DateTimeFormat("en-AU", { month: "numeric", timeZone: "Australia/Hobart" }).format(date)) - 1;
}

const needsResearch = (row) => /\bresearch\b/i.test(row?.notes ?? "");

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

// ---------------------------------------------------------------------------
// Supabase context
// ---------------------------------------------------------------------------

function supabaseClient() {
  const url = process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local.");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

/** Supabase sometimes rejects a request with "JWT issued at future" (clock skew on its side); retry those. */
async function withRetry(run, attempts = 3) {
  for (let i = 1; ; i++) {
    const results = await run();
    const error = results.find((r) => r.error)?.error;
    if (!error || i >= attempts || !/issued at future|fetch failed|timeout/i.test(error.message)) return results;
    await new Promise((resolve) => setTimeout(resolve, 2000 * i));
  }
}

async function loadContext(supabase, flags) {
  const [posts, settings, products] = await withRetry(() => Promise.all([
    supabase
      .from("blog_posts")
      .select("id, slug, title, category, tags, is_published, published_at, created_at, reference")
      .order("created_at", { ascending: false }),
    supabase.from("settings").select("key, value"),
    supabase
      .from("products")
      .select("id, slug, name, product_type, category, description, image_urls, image_url")
      .in("product_type", ["alacarte", "catering", "wholesale"])
      .eq("is_available", true)
      .eq("is_published", true)
      .order("name"),
  ]));
  if (posts.error) throw new Error(`blog_posts query failed: ${posts.error.message}`);
  if (settings.error) throw new Error(`settings query failed: ${settings.error.message}`);
  if (products.error) throw new Error(`products query failed: ${products.error.message}`);

  const siteSetting = (settings.data ?? []).find((r) => String(r.key).trim().toLowerCase() === "site_url");
  const siteUrl = String(
    flags["site-url"] ??
      process.env.BLOG_SITE_URL ??
      (siteSetting?.value || process.env.NEXT_PUBLIC_SITE_URL || "https://saigonexpress.com.au"),
  ).replace(/\/+$/, "");

  const keywords = readKeywords();

  // Internal pages the writer may link: static pages, store pages and menu categories from the keyword
  // list, live menu and catering items, and published posts.
  const links = STATIC_LINKS.map(([p, label]) => ({ path: p, label }));
  const targetPages = [...new Set(keywords.filter((r) => r.language === "en").map((r) => r.target_page))];
  for (const page of targetPages.filter((p) => p.startsWith("/stores/")).sort()) {
    links.push({ path: page, label: `Store page: ${page.slice("/stores/".length).replace(/-/g, " ")}` });
  }
  for (const page of targetPages.filter((p) => p.startsWith("/menu?category=")).sort()) {
    const name = decodeURIComponent(page.slice("/menu?category=".length).replace(/\+/g, " ")).replace(/-/g, " ");
    links.push({ path: page, label: `Menu category: ${name}` });
  }
  // Product photos the planner can pick (see catalogueIndex); wholesale products have no page of their own.
  const catalogueProducts = [];
  for (const p of products.data ?? []) {
    const kind = { alacarte: "menu", catering: "catering", wholesale: "wholesale" }[p.product_type];
    const pagePath =
      kind === "menu" ? `/menu/${encodeURIComponent(p.slug?.trim() || String(p.id))}` : kind === "catering" ? `/catering/${p.id}` : "/wholesale";
    if (kind === "menu") links.push({ path: pagePath, label: `Menu item: ${p.name}` });
    if (kind === "catering") links.push({ path: pagePath, label: `Catering item: ${p.name}` });
    catalogueProducts.push({
      id: p.id,
      kind,
      name: p.name,
      category: p.category,
      description: p.description,
      imageUrls: p.image_urls,
      imageUrl: p.image_url,
      path: pagePath,
    });
  }
  const postList = posts.data ?? [];
  restoreGeneratedFromLogs(postList);
  for (const p of postList.filter((x) => x.is_published)) {
    links.push({ path: `/news/${p.slug}`, label: `Article: ${p.title}` });
  }

  return {
    posts: postList,
    siteUrl,
    siteHost: new URL(siteUrl).hostname.replace(/^www\./, ""),
    keywords,
    links,
    catalogue: catalogueIndex(catalogueProducts),
  };
}

/**
 * Older admin builds dropped every `reference` key except `uploaded` when a post was saved, which
 * erased `reference.generated`. Put it back in memory (not in the database) from this machine's run
 * logs, matched by post id, then slug.
 */
function restoreGeneratedFromLogs(posts) {
  const missing = posts.filter((p) => !p.reference?.generated);
  if (!missing.length || !fs.existsSync(LOG_DIR)) return;
  const byId = new Map();
  const bySlug = new Map();
  for (const name of fs.readdirSync(LOG_DIR).filter((n) => n.endsWith(".json"))) {
    try {
      const log = JSON.parse(fs.readFileSync(path.join(LOG_DIR, name), "utf8"));
      const generated = log.row?.reference?.generated;
      if (!log.saved?.id || !generated) continue;
      byId.set(log.saved.id, generated);
      bySlug.set(log.saved.slug, generated);
    } catch {
      // Not a run log; ignore.
    }
  }
  for (const p of missing) {
    const generated = byId.get(p.id) ?? bySlug.get(p.slug);
    if (generated) p.reference = { ...(p.reference ?? {}), generated };
  }
}

function generatedPosts(ctx) {
  return ctx.posts.filter((p) => p.reference?.generated);
}

function nextAutoType(ctx) {
  const last = generatedPosts(ctx)[0]?.reference.generated.type;
  const i = TYPES.indexOf(last);
  return i === -1 ? TYPES[0] : TYPES[(i + 1) % TYPES.length];
}

/** nextAutoType, skipping "seo" when no keyword article is left for this month. */
function pickAutoType(ctx, now) {
  const type = nextAutoType(ctx);
  return type === "seo" && !blogCandidates(ctx, "seo", now).length ? "recipe" : type;
}

function findKeywordRow(ctx, keyword) {
  const k = normKeyword(keyword);
  return k ? ctx.keywords.find((r) => r.language === "en" && normKeyword(r.keyword) === k) ?? null : null;
}

/**
 * Unused /news keywords for a post type: "seo" takes everything except the Recipes category,
 * "recipe" takes only Recipes. Out-of-season keywords are left out unless includeOutOfSeason;
 * in-season seasonal ones come first, then priority, then CSV order.
 */
function blogCandidates(ctx, kind, now, { includeOutOfSeason = false } = {}) {
  const used = new Set(generatedPosts(ctx).map((p) => normKeyword(p.reference.generated.keyword)));
  const month = hobartMonth(now);
  return ctx.keywords
    .filter(
      (r) =>
        r.language === "en" &&
        r.target_page === "/news" &&
        !used.has(normKeyword(r.keyword)) &&
        (kind === "recipe" ? r.category === RECIPE_CATEGORY : r.category !== RECIPE_CATEGORY),
    )
    .map((r) => {
      const season = seasonOf(r);
      return { ...r, season, inSeason: inSeason(season, month), research: needsResearch(r) };
    })
    .filter((r) => includeOutOfSeason || r.inSeason !== false)
    .sort(
      (a, b) =>
        Number(b.inSeason === true) - Number(a.inSeason === true) ||
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
        a._order - b._order,
    );
}

/** Other keywords in the same categories as the candidates, as secondary-keyword ideas. */
function relatedKeywordLines(ctx, candidates) {
  const categories = [...new Set(candidates.map((c) => c.category))];
  return categories
    .map((category) => {
      const words = ctx.keywords
        .filter((r) => r.language === "en" && r.category === category && r.target_page !== "/news")
        .slice(0, 15)
        .map((r) => r.keyword);
      return words.length ? `${category}: ${words.join(", ")}` : "";
    })
    .filter(Boolean);
}

function usedPhotoKeys(ctx) {
  return new Set(generatedPosts(ctx).flatMap((p) => (p.reference.generated.photos ?? []).map((ph) => ph.key)));
}

function uniqueSlug(ctx, title) {
  let base = seoSlug(title);
  if (base.length > 80) base = base.slice(0, 80).replace(/-[^-]*$/, "");
  base ||= "article";
  const taken = new Set(ctx.posts.map((p) => p.slug));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

function cleanTags(tags) {
  const seen = new Set();
  const out = [];
  for (const raw of tags ?? []) {
    const tag = String(raw).replace(/^#+/, "").replace(/\s+/g, " ").trim();
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
  }
  return out.slice(0, 10);
}

function cutExcerpt(text, max = 160) {
  const collapsed = String(text ?? "").replace(/\s+/g, " ").trim();
  if (collapsed.length <= max) return collapsed;
  const cut = collapsed.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`;
}

// ---------------------------------------------------------------------------
// One post
// ---------------------------------------------------------------------------

async function generatePost({ ctx, writer, flags, providers, now, type, index, total }) {
  const dryRun = Boolean(flags["dry-run"]);
  const draft = Boolean(flags.draft);
  const keyword = typeof flags.keyword === "string" ? flags.keyword.trim() : "";
  const topic = typeof flags.topic === "string" ? flags.topic.trim() : "";
  const usage = createUsage();
  const log = { startedAt: new Date().toISOString(), type, model: writer.model, flags };
  const step = (text) => console.log(`[${index + 1}/${total}] ${text}`);

  // 1. Research (web search): news posts, --research, or a --keyword whose notes ask for it.
  let research = null;
  const doResearch = async (forKeyword) => {
    step(`Researching (${type === "news" ? "recent Australian food news" : `facts for "${forKeyword || topic}"`}) with web search…`);
    research = await writer.research({ type, keyword: forKeyword, topic, existingPosts: ctx.posts, now, usage });
    log.research = research;
    step(`  ${research.sources.length} sources found`);
  };
  if (type === "news" || flags.research || needsResearch(findKeywordRow(ctx, keyword))) await doResearch(keyword);

  // 2. Plan
  const candidates = type !== "news" && !keyword ? blogCandidates(ctx, type, now).slice(0, 25) : [];
  if (type === "seo" && !keyword && !candidates.length) {
    throw new Error("Every in-season /news keyword in docs/seo/keywords.csv has been used. Pass --keyword or --type recipe/news.");
  }
  const planInput = {
    type,
    now,
    keyword,
    topic,
    candidates,
    relatedKeywords: type === "seo" ? relatedKeywordLines(ctx, candidates.length ? candidates : blogCandidates(ctx, "seo", now)) : [],
    existingPosts: ctx.posts,
    links: ctx.links,
    catalogueLines: providers.includes("catalogue") ? ctx.catalogue.map(catalogueLine) : [],
    usage,
  };
  step("Planning…");
  let plan = await writer.plan({ ...planInput, researchNotes: research?.notes ?? "" });
  step(`  keyword: "${plan.primary_keyword}" · ${plan.category} · ${plan.working_title}`);
  const chosenRow = findKeywordRow(ctx, plan.primary_keyword);
  if (candidates.length && !candidates.some((c) => normKeyword(c.keyword) === normKeyword(plan.primary_keyword))) {
    console.warn(`  ! "${plan.primary_keyword}" isn't one of the candidate keywords; continuing.`);
  }
  // The chosen keyword asks for current facts: research it, then plan again with the notes.
  if (!research && needsResearch(chosenRow)) {
    await doResearch(plan.primary_keyword);
    step("Planning again with the research…");
    plan = await writer.plan({ ...planInput, keyword: plan.primary_keyword, candidates: [], researchNotes: research.notes });
  }
  log.plan = plan;

  // 3. Photos: the stock libraries per brief, then the product photos the planner picked.
  const stockProviders = providers.filter((p) => p !== "catalogue");
  const exclude = usedPhotoKeys(ctx);
  const photoGroups = [];
  const candidateMap = new Map();
  if (stockProviders.length) step(`Searching photos (${stockProviders.join(", ")})…`);
  for (const brief of stockProviders.length ? plan.photo_briefs.slice(0, 3) : []) {
    let { candidates: found, errors } = await searchPhotos(brief.query, { providers, perProvider: 4, exclude });
    if (!found.length && brief.query.split(/\s+/).length > 2) {
      const shorter = brief.query.split(/\s+/).slice(0, 2).join(" ");
      ({ candidates: found, errors } = await searchPhotos(shorter, { providers, perProvider: 4, exclude }));
    }
    for (const e of errors) console.warn(`  ! ${e}`);
    for (const c of found) candidateMap.set(c.key, c);
    photoGroups.push({ brief, candidates: found.map((c) => ({ key: c.key, line: describeCandidate(c) })) });
    step(`  "${brief.query}": ${found.length} candidates`);
  }
  // Our own photos may appear in several posts, so they aren't excluded like stock photos.
  if (providers.includes("catalogue")) {
    const { candidates: own, dropped } = await catalogueCandidates(ctx.catalogue, plan.catalogue_photos);
    for (const c of own) candidateMap.set(c.key, c);
    photoGroups.push({
      heading: "Our own product photos (Saigon Express catalogue):",
      candidates: own.map((c) => ({ key: c.key, line: describeCandidate(c) })),
    });
    step(`  Our product photos: ${own.length ? own.map((c) => c.title).join(", ") : "none picked"}`);
    if (dropped.length) console.warn(`  ! Product photos left out: ${dropped.join("; ")}`);
  }
  log.photoGroups = photoGroups;

  // 4. Write
  step("Writing…");
  const article = await writer.write({
    type,
    now,
    planResult: plan,
    researchNotes: research?.notes ?? "",
    photoGroups,
    existingPosts: ctx.posts,
    links: ctx.links,
    usage,
  });
  log.article = article;

  // 5. Photos chosen by the writer
  const slug = uniqueSlug(ctx, article.title);
  const featured = candidateMap.get(article.featured_photo) ?? null;
  if (article.featured_photo && !featured) console.warn(`  ! Unknown cover photo key "${article.featured_photo}"; no cover photo.`);
  if (!featured) console.warn("  ! No cover photo: the news cards will show the default image.");
  const inline = [];
  const seenSlots = new Set();
  for (const choice of article.inline_photos ?? []) {
    const photo = candidateMap.get(choice.photo);
    if (!photo || photo.key === featured?.key || seenSlots.has(choice.slot) || inline.length >= 2) continue;
    seenSlots.add(choice.slot);
    inline.push({ ...choice, candidate: photo });
  }

  const uploaded = [];
  const photoLog = [];
  let featuredUrl = null;
  if (featured) {
    try {
      const result = await materializePhoto(featured, { slug, dryRun });
      featuredUrl = result.url;
      if (result.uploaded) uploaded.push(result.uploaded);
      photoLog.push({ role: "cover", key: featured.key, url: featuredUrl, pageUrl: featured.pageUrl, creator: featured.creator, licence: featured.licence });
    } catch (error) {
      console.warn(`  ! Cover photo failed (${error.message}); continuing without it.`);
    }
  }
  const photoSlots = new Map();
  for (const choice of inline) {
    try {
      const result = await materializePhoto(choice.candidate, { slug, dryRun });
      if (result.uploaded) uploaded.push(result.uploaded);
      // Every copy is at most 1600 px wide with the original's shape (the Unsplash link asks for w=1600).
      const { width: w, height: h } = choice.candidate;
      const width = Math.min(w, 1600);
      photoSlots.set(choice.slot, {
        src: result.url,
        alt: choice.alt,
        width,
        height: w > 0 ? Math.round((h * width) / w) : 0,
        creditHtml: photoCreditHtml(choice.candidate),
      });
      photoLog.push({ role: "inline", slot: choice.slot, key: choice.candidate.key, url: result.url, pageUrl: choice.candidate.pageUrl, creator: choice.candidate.creator, licence: choice.candidate.licence });
    } catch (error) {
      console.warn(`  ! Inline photo ${choice.candidate.key} failed (${error.message}); skipped.`);
    }
  }

  // 6. HTML
  const removedLinks = [];
  const internal = new Set(ctx.links.map((l) => normaliseLink(l.path)));
  const external = new Set((research?.sources ?? []).map((s) => normaliseLink(s.url)));
  const content = markdownToArticleHtml(article.content_markdown, {
    photos: photoSlots,
    coverCreditHtml: featuredUrl ? photoCreditHtml(featured, "Cover photo") : "",
    siteHost: ctx.siteHost,
    allowedLinks: { internal, external },
    removedLinks,
  });
  if (removedLinks.length) console.warn(`  ! Removed links not in the allowed lists: ${removedLinks.join(", ")}`);
  const words = wordCount(content);
  if (words < 700) console.warn(`  ! Only ${words} words.`);

  const excerpt = cutExcerpt(article.excerpt);
  if (article.excerpt.trim().length > 160) console.warn(`  ! Excerpt was ${article.excerpt.trim().length} characters; cut to 160.`);
  const publishedAt = flags["publish-at"] ? new Date(String(flags["publish-at"])) : now;
  if (Number.isNaN(publishedAt.getTime())) throw new Error(`Invalid --publish-at: ${flags["publish-at"]}`);

  const costUsd = estimateCostUsd(usage, writer.model);
  const sources = (research?.sources ?? []).sort((a, b) => Number(b.cited) - Number(a.cited)).slice(0, 20);
  const row = {
    slug,
    title: article.title.trim(),
    excerpt,
    content,
    category: article.category,
    featured_image_url: featuredUrl,
    tags: cleanTags(article.tags),
    published_at: publishedAt.toISOString(),
    is_published: !draft,
    reference: {
      uploaded,
      generated: {
        by: "scripts/generate-blog-post.mjs",
        model: writer.model,
        servedBy: usage.servedBy,
        type,
        keyword: plan.primary_keyword,
        secondaryKeywords: plan.secondary_keywords,
        angle: plan.angle,
        newsStoryUrl: plan.news_story_url || null,
        sources: sources.map(({ url, title, pageAge }) => ({ url, title, pageAge })),
        photos: photoLog,
        wordCount: words,
        removedLinks,
        usage,
        costUsd,
        generatedAt: new Date().toISOString(),
      },
    },
  };

  // 7. Save
  let saved = null;
  if (!dryRun) {
    step(`Saving to Supabase (${draft ? "draft" : "published"})…`);
    const supabase = supabaseClient();
    const { data, error } = await supabase.from("blog_posts").insert(row).select("id, slug").single();
    if (error) throw new Error(`Insert failed: ${error.message}`);
    saved = data;

    const byslug = new Map(ctx.posts.map((p) => [p.slug, p.id]));
    const related = [...new Set(article.related_slugs ?? [])]
      .map((s) => byslug.get(s))
      .filter((id) => id && id !== saved.id)
      .slice(0, 3);
    if (related.length) {
      const { error: relError } = await supabase
        .from("blog_post_related")
        .insert(related.map((id, i) => ({ post_id: saved.id, related_post_id: id, sort_order: i + 1 })));
      if (relError) console.warn(`  ! Related posts not saved: ${relError.message}`);
    }
  }

  // 8. Log and preview
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const base = path.join(LOG_DIR, `${stamp()}-${slug}`);
  fs.writeFileSync(`${base}.json`, `${JSON.stringify({ ...log, saved, row }, null, 2)}\n`, "utf8");
  fs.writeFileSync(`${base}.html`, previewDocument(row), "utf8");

  // Keep the in-memory list current so the next post in this run doesn't repeat this one.
  ctx.posts.unshift({ ...row, id: saved?.id ?? -1 - index, created_at: new Date().toISOString() });

  step(`Done: "${row.title}" (${words} words, ${row.category}) · ~US$${costUsd.toFixed(2)}`);
  step(`  ${dryRun ? "Not saved (dry run)" : `${ctx.siteUrl}/news/${slug}`}`);
  step(`  Preview: ${path.relative(root, `${base}.html`)}`);
  return { row, saved, costUsd };
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

function printHelp() {
  const source = fs.readFileSync(fileURLToPath(import.meta.url), "utf8");
  const header = source.match(/\/\*\*([\s\S]*?)\*\//)?.[1] ?? "";
  console.log(header.replace(/^ \* ?/gm, "").trim());
}

async function cmdTopics(flags) {
  const ctx = await loadContext(supabaseClient(), flags);
  const now = new Date();
  console.log(`Next --type auto: ${pickAutoType(ctx, now)} · generated posts so far: ${generatedPosts(ctx).length}`);
  console.log("Order = what the planner is offered first: in-season topics, then priority, then CSV order.");
  const line = (c) =>
    `  ${c.priority}  ${c.keyword}  (${c.category}${c.season ? `, season ${c.season.label}` : ""}${c.research ? ", research" : ""})`;
  for (const [kind, title] of [
    ["seo", "--type seo (keyword articles)"],
    ["recipe", "--type recipe (recipe keywords; the writer picks a dish itself when none suit)"],
  ]) {
    const all = blogCandidates(ctx, kind, now, { includeOutOfSeason: true });
    const ready = all.filter((c) => c.inSeason !== false);
    const later = all.filter((c) => c.inSeason === false);
    console.log(`\n${title}: ${ready.length} ready now${later.length ? `, ${later.length} out of season` : ""}`);
    for (const c of ready) console.log(line(c));
    if (later.length) {
      console.log("  Out of season (written when their months come round):");
      for (const c of later) console.log(`  ${line(c)}`);
    }
  }
}

async function cmdPing(flags) {
  const writer = createBlogWriter({ model: flags.model ?? DEFAULT_MODEL, brandBrief: "(ping)" });
  const result = await writer.ping();
  console.log(`OK: ${result.model} replied "${result.text}"`);
}

/**
 * `npm run seo:keywords -- discover --add`: live menu items, catering products and store suburbs that no
 * keyword covers yet become P3 rows in docs/seo/keywords.csv (and KEYWORDS.md is rebuilt). A failure
 * is reported, not thrown: the run goes on with the CSV as it is.
 */
function pullLatestKeywords() {
  console.log("Pulling the latest keywords (seo-keywords.mjs discover --add)…");
  try {
    execFileSync(process.execPath, [path.join(root, "scripts/seo-keywords.mjs"), "discover", "--add"], {
      cwd: root,
      stdio: "inherit",
    });
  } catch (error) {
    console.warn(`  ! Keyword pull failed (${String(error.message).split("\n")[0]}); using docs/seo/keywords.csv as it is.`);
  }
}

async function cmdGenerate(flags) {
  const count = Math.max(1, Number.parseInt(flags.count ?? "1", 10) || 1);
  if (flags.type && ![...TYPES, "auto"].includes(flags.type)) throw new Error(`--type must be auto, ${TYPES.join(", ")}`);

  const { ready: providers, skipped } = availableProviders(flags.photos ?? "auto");
  if (skipped.length) console.log(`Photo libraries skipped: ${skipped.join("; ")}`);
  if (!providers.length) {
    throw new Error("No photo library available. Add UNSPLASH_ACCESS_KEY / PIXABAY_API_KEY or use --photos catalogue,openverse,wikimedia.");
  }

  if (!flags["skip-keywords"]) pullLatestKeywords();
  const ctx = await loadContext(supabaseClient(), flags);
  // --keyword without --type: a keyword in the Recipes category writes a recipe, anything else an SEO article.
  const keywordRow = typeof flags.keyword === "string" ? findKeywordRow(ctx, flags.keyword) : null;
  const requestedType =
    flags.type ?? (flags.keyword ? (keywordRow?.category === RECIPE_CATEGORY ? "recipe" : "seo") : "auto");
  const writer = createBlogWriter({ model: flags.model ?? DEFAULT_MODEL, brandBrief: fs.readFileSync(BRIEF_PATH, "utf8") });
  const mode = flags["dry-run"] ? "dry run" : flags.draft ? "drafts" : "publish";
  console.log(`Writing ${count} post(s) with ${writer.model} · ${mode} · site ${ctx.siteUrl}`);

  const results = [];
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const type = requestedType === "auto" ? pickAutoType(ctx, new Date()) : requestedType;
    try {
      results.push(await generatePost({ ctx, writer, flags, providers, now: new Date(), type, index: i, total: count }));
    } catch (error) {
      failed++;
      console.error(`[${i + 1}/${count}] Failed: ${error.message}`);
    }
  }

  if (results.some((r) => r.saved && r.row.is_published)) {
    console.log(
      "Published posts show on the site once its blog cache is cleared: npm run cache:revalidate -- blog-posts (or from the admin).",
    );
  }
  const total = results.reduce((sum, r) => sum + r.costUsd, 0);
  console.log(`Finished: ${results.length} written, ${failed ? `${failed} failed, ` : ""}~US$${total.toFixed(2)} in API usage.`);
  if (failed) process.exitCode = 1;
}

async function main() {
  for (const file of [".env.local", ".env", "admin/.env.local", "admin/.env"]) loadEnvFile(path.join(root, file));
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (flags.help || command === "help") return printHelp();
  if (command === "topics") return cmdTopics(flags);
  if (command === "ping") return cmdPing(flags);
  if (command === "generate") return cmdGenerate(flags);
  throw new Error(`Unknown command "${command}". Run with --help.`);
}

main().catch((error) => {
  console.error(error?.stack ?? error);
  process.exitCode = 1;
});
