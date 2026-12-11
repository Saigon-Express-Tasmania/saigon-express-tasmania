#!/usr/bin/env node
/**
 * Writes blog posts for /news with Claude, illustrates them with photos of our own products and free
 * stock photos (Pexels, Unsplash, Pixabay, Openverse, Wikimedia Commons — no AI images) and saves them
 * to Supabase. A published post clears the site's blog cache (npm run cache:revalidate -- blog-posts),
 * so it shows on the site straight away.
 *
 * The admin AI assistant's Blog scope writes posts the same way: the writing rules
 * (scripts/blog-writing-rules.md), the markdown → HTML step and the checks (scripts/lib/blog/), the
 * keywords and trends (public.seo_keywords, public.seo_trend_runs) and the photo searchers
 * (supabase/functions/_shared/seo/) are shared.
 *
 * Usage (run from the repo root):
 *   npm run blog:generate -- [options]
 *   node scripts/generate-blog-post.mjs [command] [options]
 *
 * Commands:
 *   (none)        Generate and publish post(s). See options.
 *   topics        Show what each type will pick from next: unused blog keywords, in-season first. No API calls.
 *   ping          Send a one-line request to check the Anthropic key and the model.
 *
 * Options:
 *   --type auto|seo|recipe|news   What to write (default auto: the next type after the last generated post).
 *                                 seo = a blog keyword (target page /news) from the keyword list, any category
 *                                 but Recipes; recipe = a Recipes keyword, or a dish the writer picks when none
 *                                 suit; news = recent Australian food news found with web search.
 *   --keyword "what is pho"       Target this keyword (implies --type recipe for a Recipes keyword, else seo).
 *   --topic "free text"           Steer the subject, e.g. "Christmas catering ideas" or "mango season".
 *   --count N                     Posts to write in this run (default 1).
 *   --draft                       Save with is_published=false (review and publish in the admin).
 *   --dry-run                     Don't upload or save; only write the preview to refs/blog-generator/.
 *   --research                    Use web search for seo and recipe posts too (always on for news).
 *   --photos auto|catalogue|pexels|unsplash|pixabay|openverse|wikimedia
 *                                 Photo sources (default auto: those switched on in the admin's Settings →
 *                                 Blog & SEO that have a key; comma-separate to combine, e.g. --photos
 *                                 catalogue,wikimedia). catalogue = photos of our own menu items, catering packs
 *                                 and wholesale products that match the post; the caption links the product.
 *   --model claude-opus-5-5       Claude model (default claude-opus-5-5).
 *   --publish-at 2027-01-10T08:00:00+11:00    Publish date (default now). A future date schedules the post.
 *   --site-url https://...        The site's address, used to read its sitemap, recognise internal links and
 *                                 print post URLs (default: the site_url setting in Supabase).
 *
 * After writing, code checks the article (scripts/lib/blog/checks.ts: keyword placement, length, links
 * to real pages, recipe and FAQ structure, photo slots). If it finds errors, the writer gets one more
 * go with them; if errors remain, the post is saved as a draft and the reasons are printed.
 *
 * Topics: add keywords on the admin's SEO keywords page (or ask the assistant) with target page "/news"
 * (category "Recipes" for recipes). Two conventions in a keyword's notes:
 *   season Nov-Dec   only offered in those months (Hobart time), and ahead of other topics then
 *   research         the post gets a web search for current facts (events, dates, places) first
 * A keyword counts as used once a post has it as its primary keyword. New product and store keywords:
 * `npm run seo:keywords -- discover --add`, or the assistant's discover_keywords.
 *
 * Settings: the photo keys and options come from the admin's Settings → Blog & SEO, else from .env.local
 * (PEXELS_API_KEY, UNSPLASH_ACCESS_KEY, UNSPLASH_APP_NAME, PIXABAY_API_KEY); the Anthropic key from
 * ANTHROPIC_API_KEY, else Settings → AI assistant.
 * Env (.env.local; admin/.env is read too for the R2 keys): SUPABASE_SERVICE_ROLE_KEY,
 * NEXT_PUBLIC_SUPABASE_URL, and VITE_R2_* (or R2_*) for copying photos into the post's folder on the CDN.
 *
 * Output: refs/blog-generator/<timestamp>-<slug>.html (preview) and .json (everything the run produced,
 * including token usage and the estimated cost).
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  candidateLine,
  keywordsCompete,
  keywordTokens,
  normalizeKeyword,
  rankBlogCandidates,
  RECIPE_CATEGORY,
  trendLine,
  trimTrends,
} from "../supabase/functions/_shared/seo/keywords.ts";
import { hobartDate } from "../supabase/functions/_shared/seo/season.ts";
import { fetchSitemapPaths } from "../supabase/functions/_shared/seo/sitemap.ts";
import { DEFAULT_MODEL, createBlogWriter, createUsage, estimateCostUsd } from "./lib/blog-ai.mjs";
import { cleanTags, cutExcerpt, normaliseLink, previewDocument, renderArticle, uniqueSlug } from "./lib/blog/article.ts";
import { checkArticle } from "./lib/blog/checks.ts";
import { buildInternalPages, internalPathSet, relevantPages } from "./lib/blog/internal-pages.ts";
import {
  anthropicApiKey,
  loadKeywordTable,
  loadLatestTrends,
  loadScriptEnv,
  loadSeoSetup,
  serviceClient,
} from "./lib/keyword-store.mjs";
import {
  availableProviders,
  catalogueCandidates,
  catalogueIndex,
  describeCandidate,
  materializePhoto,
  photoCreditHtml,
  searchStock,
  smallImageUrl,
  thumbnailBlock,
} from "./lib/stock-photos.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG_DIR = path.join(root, "refs/blog-generator");
const BRIEF_PATH = path.join(root, "scripts/blog-brand-brief.md");
const RULES_PATH = path.join(root, "scripts/blog-writing-rules.md");
const TRENDS_FILE = path.join(root, "refs/seo-trends/latest.json");
const TYPES = ["seo", "recipe", "news"];
// --skip-keywords is accepted and ignored: runs no longer pull keywords first.
const BOOLEAN_FLAGS = new Set(["draft", "dry-run", "research", "skip-keywords", "help"]);
// Photos shown to the writer per stock photo brief, and our own product photos per post.
const STOCK_PER_BRIEF = 8;
const CATALOGUE_PICKS = 5;

// ---------------------------------------------------------------------------
// Args
// ---------------------------------------------------------------------------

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

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
}

// ---------------------------------------------------------------------------
// Supabase context
// ---------------------------------------------------------------------------

/** Supabase sometimes rejects a request with "JWT issued at future" (clock skew on its side); retry those. */
async function withRetry(run, attempts = 3) {
  for (let i = 1; ; i++) {
    const results = await run();
    const error = results.find((r) => r.error)?.error;
    if (!error || i >= attempts || !/issued at future|fetch failed|timeout/i.test(error.message)) return results;
    await new Promise((resolve) => setTimeout(resolve, 2000 * i));
  }
}

const isLive = (post, now = new Date()) =>
  post.is_published && (!post.published_at || new Date(post.published_at).getTime() <= now.getTime());

/** The keyword a post targets: its primary_keyword, else the one it was generated for. */
const postKeyword = (post) => post.primary_keyword || post.reference?.generated?.keyword || "";

async function loadContext(supabase, flags) {
  const [posts, settings, products] = await withRetry(() =>
    Promise.all([
      supabase
        .from("blog_posts")
        .select("id, slug, title, category, tags, is_published, published_at, created_at, primary_keyword, reference")
        .order("created_at", { ascending: false }),
      supabase.from("settings").select("key, value"),
      supabase
        .from("products")
        .select("id, slug, name, product_type, category, description, image_urls, image_url")
        .in("product_type", ["alacarte", "catering", "wholesale"])
        .eq("is_available", true)
        .eq("is_published", true)
        .order("name"),
    ]),
  );
  if (posts.error) {
    const hint = /primary_keyword/.test(posts.error.message)
      ? " The column comes with the 20261210140000_blog_seo migration: run npm run supabase:push."
      : "";
    throw new Error(`blog_posts query failed: ${posts.error.message}.${hint}`);
  }
  if (settings.error) throw new Error(`settings query failed: ${settings.error.message}`);
  if (products.error) throw new Error(`products query failed: ${products.error.message}`);
  const keywords = await loadKeywordTable(supabase);

  const siteSetting = (settings.data ?? []).find((r) => String(r.key).trim().toLowerCase() === "site_url");
  const siteUrl = String(
    flags["site-url"] ??
      process.env.BLOG_SITE_URL ??
      (siteSetting?.value || process.env.NEXT_PUBLIC_SITE_URL || "https://saigonexpress.com.au"),
  ).replace(/\/+$/, "");

  const postList = posts.data ?? [];
  restoreGeneratedFromLogs(postList);

  // Pages a post may link: only those the live sitemap or the database knows.
  let sitemapPaths = [];
  try {
    sitemapPaths = await fetchSitemapPaths(siteUrl);
  } catch (error) {
    console.warn(`  ! ${siteUrl}/sitemap.xml not read (${error.message}); internal links are checked against the database only.`);
  }
  const pages = buildInternalPages({
    products: products.data ?? [],
    posts: postList.filter((p) => isLive(p)),
    targetPages: keywords.filter((r) => r.language === "en").map((r) => r.target_page),
    sitemapPaths,
  });

  // Product photos (wholesale products have no page of their own).
  const kinds = { alacarte: "menu", catering: "catering", wholesale: "wholesale" };
  const thumbs = new Map();
  const catalogue = catalogueIndex(
    (products.data ?? []).map((p) => {
      const kind = kinds[p.product_type];
      const pagePath =
        kind === "menu"
          ? `/menu/${encodeURIComponent(p.slug?.trim() || String(p.id))}`
          : kind === "catering"
            ? `/catering/${p.id}`
            : "/wholesale";
      const thumb = smallImageUrl(p.image_urls, p.image_url);
      if (thumb) thumbs.set(String(p.id), thumb);
      return {
        id: p.id,
        kind,
        name: p.name,
        category: p.category,
        description: p.description,
        imageUrls: p.image_urls,
        imageUrl: p.image_url,
        path: pagePath,
      };
    }),
  );

  const used = new Map();
  for (const post of postList) {
    const keyword = normalizeKeyword(postKeyword(post));
    if (keyword && !used.has(keyword)) used.set(keyword, post);
  }

  return {
    posts: postList,
    siteUrl,
    siteHost: new URL(siteUrl).hostname.replace(/^www\./, ""),
    keywords,
    used,
    pages,
    internalPaths: internalPathSet(pages),
    catalogue,
    catalogueThumbs: thumbs,
    trends: await loadTrends(supabase),
  };
}

/** The latest trend run, trimmed like fbposter does: from the database, else refs/seo-trends/latest.json. */
async function loadTrends(supabase) {
  let run = null;
  try {
    run = await loadLatestTrends(supabase);
  } catch (error) {
    console.warn(`  ! Trends not read from the database (${error.message}).`);
  }
  if (!run && fs.existsSync(TRENDS_FILE)) {
    try {
      run = JSON.parse(fs.readFileSync(TRENDS_FILE, "utf8"));
    } catch {
      run = null;
    }
  }
  if (!run?.items?.length) return { generatedAt: null, items: [] };
  return { generatedAt: run.generated_at ?? null, items: trimTrends(run.items, 12) };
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
  const k = normalizeKeyword(keyword);
  return k ? (ctx.keywords.find((r) => r.language === "en" && r.normalized === k) ?? null) : null;
}

/** Unused, active blog keywords for a post type, best first (rankBlogCandidates, Hobart month). */
function blogCandidates(ctx, kind, now, { includeOutOfSeason = false } = {}) {
  return rankBlogCandidates(ctx.keywords, {
    kind,
    month: hobartDate(now).month,
    used: new Set(ctx.used.keys()),
    includeOutOfSeason,
  });
}

/** Other keywords in the same categories as the candidates, as secondary-keyword ideas. */
function relatedKeywordLines(ctx, candidates) {
  const categories = [...new Set(candidates.map((c) => c.category))];
  return categories
    .map((category) => {
      const words = ctx.keywords
        .filter((r) => r.language === "en" && r.status === "active" && r.category === category && r.target_page !== "/news")
        .slice(0, 15)
        .map((r) => r.keyword);
      return words.length ? `${category}: ${words.join(", ")}` : "";
    })
    .filter(Boolean);
}

function usedPhotoKeys(ctx) {
  return new Set(generatedPosts(ctx).flatMap((p) => (p.reference.generated.photos ?? []).map((ph) => ph.key)));
}

/** Up to `limit` candidates, taking one library at a time so that no library fills the list. */
function interleave(candidates, limit) {
  const byProvider = new Map();
  for (const c of candidates) {
    if (!byProvider.has(c.provider)) byProvider.set(c.provider, []);
    byProvider.get(c.provider).push(c);
  }
  const lists = [...byProvider.values()];
  const out = [];
  for (let i = 0; out.length < limit && lists.some((l) => l[i]); i++) {
    for (const list of lists) if (list[i] && out.length < limit) out.push(list[i]);
  }
  return out;
}

/** Our products whose name or category shares the most words with the post's subject. */
function pickCatalogue(entries, subject, limit = CATALOGUE_PICKS) {
  const wanted = new Set(keywordTokens(subject));
  if (!wanted.size) return [];
  return entries
    .map((entry) => ({
      entry,
      score: new Set(keywordTokens(`${entry.name} ${entry.category}`).filter((w) => wanted.has(w))).size,
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.entry);
}

// ---------------------------------------------------------------------------
// One post
// ---------------------------------------------------------------------------

/**
 * The article's photos, HTML and check report. `urls` maps a photo key to its stored URL; without it
 * (before the photos are stored) the previews are used.
 */
function buildArticle(article, { candidateMap, ctx, allowedExternal, primaryKeyword, type, urls = null }) {
  const notes = [];
  const cover = candidateMap.get(article.featured_photo) ?? null;
  if (article.featured_photo && !cover) notes.push(`Unknown cover photo key "${article.featured_photo}": no cover photo.`);
  const inline = [];
  const seenSlots = new Set();
  for (const choice of article.inline_photos ?? []) {
    const photo = candidateMap.get(choice.photo);
    if (!photo) {
      notes.push(`Unknown photo key "${choice.photo}" for slot ${choice.slot}.`);
      continue;
    }
    if (photo.key === cover?.key || seenSlots.has(choice.slot) || inline.length >= 2) continue;
    seenSlots.add(choice.slot);
    inline.push({ ...choice, candidate: photo });
  }

  const photos = new Map();
  for (const choice of inline) {
    const c = choice.candidate;
    // Every stored copy is at most 1600 px wide with the original's shape (the Unsplash link asks for w=1600).
    const width = Math.min(c.width, 1600);
    photos.set(choice.slot, {
      src: urls?.get(c.key) ?? c.thumbUrl ?? c.sourceUrl,
      alt: choice.alt,
      width,
      height: c.width > 0 ? Math.round((c.height * width) / c.width) : 0,
      creditHtml: photoCreditHtml(c),
    });
  }
  const excerpt = cutExcerpt(article.excerpt);
  const tags = cleanTags(article.tags);
  const render = renderArticle(article.content_markdown, {
    photos,
    coverCreditHtml: cover ? photoCreditHtml(cover, "Cover photo") : "",
    siteHost: ctx.siteHost,
    allowedInternal: ctx.internalPaths,
    allowedExternal,
  });
  const report = checkArticle({
    title: article.title,
    excerpt,
    category: article.category,
    tags,
    primaryKeyword,
    postType: type,
    markdown: article.content_markdown,
    render,
    photoSlotsGiven: [...photos.keys()],
    hasCover: Boolean(cover),
    alts: inline.map((c) => c.alt),
  });
  return { cover, inline, excerpt, tags, render, report, notes };
}

async function generatePost({ ctx, writer, setup, flags, providers, now, type, index, total }) {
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
  if (type === "news" || flags.research || findKeywordRow(ctx, keyword)?.needs_research) await doResearch(keyword);

  // 2. Plan
  const candidates = type !== "news" && !keyword ? blogCandidates(ctx, type, now).slice(0, 25) : [];
  if (type === "seo" && !keyword && !candidates.length) {
    throw new Error("Every in-season blog keyword has been used. Add some on the admin's SEO keywords page, or pass --keyword or --type recipe/news.");
  }
  const subject = [keyword, topic, ...candidates.slice(0, 10).map((c) => c.keyword)].join(" ");
  const planInput = {
    type,
    now,
    keyword,
    topic,
    candidateLines: candidates.map(candidateLine),
    relatedKeywords: type === "seo" ? relatedKeywordLines(ctx, candidates.length ? candidates : blogCandidates(ctx, "seo", now)) : [],
    trendLines: type === "recipe" ? [] : ctx.trends.items.map(trendLine),
    existingPosts: ctx.posts,
    links: relevantPages(ctx.pages, subject, 40),
    usage,
  };
  step("Planning…");
  let plan = await writer.plan({ ...planInput, researchNotes: research?.notes ?? "" });
  step(`  keyword: "${plan.primary_keyword}" · ${plan.category} · ${plan.working_title}`);
  const chosenRow = findKeywordRow(ctx, plan.primary_keyword);
  if (candidates.length && !candidates.some((c) => c.normalized === normalizeKeyword(plan.primary_keyword))) {
    console.warn(`  ! "${plan.primary_keyword}" isn't one of the candidate keywords; continuing.`);
  }
  // One keyword per post: a keyword another post targets would compete with it in Google.
  const owner = ctx.used.get(normalizeKeyword(plan.primary_keyword));
  if (owner) {
    if (!keyword) {
      throw new Error(
        `"${plan.primary_keyword}" is already the keyword of /news/${owner.slug}. Run again, or pass --keyword or --topic.`,
      );
    }
    console.warn(`  ! /news/${owner.slug} already targets "${plan.primary_keyword}": the two posts will compete in Google.`);
  }
  const competing = ctx.posts.filter(
    (p) => p !== owner && postKeyword(p) && keywordsCompete(plan.primary_keyword, postKeyword(p)),
  );
  for (const p of competing) console.warn(`  ! Close to /news/${p.slug} ("${postKeyword(p)}"): make sure the angle differs.`);
  // The chosen keyword asks for current facts: research it, then plan again with the notes.
  if (!research && chosenRow?.needs_research) {
    await doResearch(plan.primary_keyword);
    step("Planning again with the research…");
    plan = await writer.plan({ ...planInput, keyword: plan.primary_keyword, candidateLines: [], researchNotes: research.notes });
  }
  log.plan = plan;

  // 3. Photos: the stock libraries per brief, then our own product photos that match the subject.
  const stockProviders = providers.filter((p) => p !== "catalogue");
  const exclude = usedPhotoKeys(ctx);
  const photoGroups = [];
  const candidateMap = new Map();
  if (stockProviders.length) step(`Searching photos (${stockProviders.join(", ")})…`);
  for (const brief of stockProviders.length ? plan.photo_briefs.slice(0, 3) : []) {
    let { candidates: found, errors } = await searchStock(brief.query, { providers: stockProviders, perProvider: 4, exclude, setup });
    if (!found.length && brief.query.split(/\s+/).length > 2) {
      const shorter = brief.query.split(/\s+/).slice(0, 2).join(" ");
      ({ candidates: found, errors } = await searchStock(shorter, { providers: stockProviders, perProvider: 4, exclude, setup }));
    }
    for (const e of errors) console.warn(`  ! ${e}`);
    found = interleave(
      found.filter((c) => !candidateMap.has(c.key)),
      STOCK_PER_BRIEF,
    );
    for (const c of found) candidateMap.set(c.key, c);
    photoGroups.push({ brief, candidates: found });
    step(`  "${brief.query}": ${found.length} candidates`);
  }
  // Our own photos may appear in several posts, so they aren't excluded like stock photos.
  if (providers.includes("catalogue")) {
    const picked = pickCatalogue(ctx.catalogue, [
      plan.primary_keyword,
      ...plan.secondary_keywords,
      ...plan.photo_briefs.map((b) => `${b.query} ${b.shows}`),
    ].join(" "));
    const { candidates: own, dropped } = await catalogueCandidates(picked, ctx.catalogueThumbs);
    for (const c of own) candidateMap.set(c.key, c);
    photoGroups.push({ heading: "Our own product photos (Saigon Express catalogue):", candidates: own });
    step(`  Our product photos: ${own.length ? own.map((c) => c.title).join(", ") : "none match"}`);
    if (dropped.length) console.warn(`  ! Product photos left out: ${dropped.join("; ")}`);
  }
  // The writer looks at each candidate, not only its description.
  const images = await Promise.all([...candidateMap.values()].map(async (c) => [c.key, await thumbnailBlock(c)]));
  const imageByKey = new Map(images);
  const shownGroups = photoGroups.map((g) => ({
    ...g,
    candidates: g.candidates.map((c) => ({ key: c.key, line: describeCandidate(c), image: imageByKey.get(c.key) })),
  }));
  log.photoGroups = shownGroups.map((g) => ({ ...g, candidates: g.candidates.map(({ key, line, image }) => ({ key, line, seen: Boolean(image) })) }));

  // 4. Write, check, and revise once if the checks find errors.
  const writePages = relevantPages(
    ctx.pages,
    [plan.primary_keyword, ...plan.secondary_keywords, plan.working_title, ...plan.outline].join(" "),
    40,
  );
  for (const p of plan.internal_links ?? []) {
    const known = ctx.pages.find((page) => page.path === normaliseLink(p));
    if (known && !writePages.includes(known)) writePages.push(known);
  }
  step(`Writing (${[...imageByKey.values()].filter(Boolean).length} photos to look at)…`);
  const { article: firstDraft, messages } = await writer.write({
    type,
    now,
    planResult: plan,
    researchNotes: research?.notes ?? "",
    photoGroups: shownGroups,
    existingPosts: ctx.posts,
    links: writePages,
    usage,
  });
  let article = firstDraft;
  const sources = (research?.sources ?? []).sort((a, b) => Number(b.cited) - Number(a.cited)).slice(0, 20);
  const buildOptions = {
    candidateMap,
    ctx,
    allowedExternal: new Set((research?.sources ?? []).map((s) => normaliseLink(s.url))),
    primaryKeyword: plan.primary_keyword,
    type,
  };
  let built = buildArticle(article, buildOptions);
  if (built.report.errors.length) {
    step(`Checks found ${built.report.errors.length} problem(s); revising…`);
    for (const e of built.report.errors) console.warn(`  - ${e}`);
    log.firstDraft = { article, errors: built.report.errors };
    article = await writer.revise({ messages, article, problems: [...built.report.errors, ...built.notes], usage });
    built = buildArticle(article, buildOptions);
  }
  log.article = article;
  for (const note of built.notes) console.warn(`  ! ${note}`);
  for (const w of built.report.warnings) console.warn(`  ~ ${w}`);
  if (built.render.removedLinks.length) {
    console.warn(`  ! Links removed (not a page of ours or a research source): ${built.render.removedLinks.join(", ")}`);
  }
  const failed = built.report.errors;
  if (failed.length) {
    console.warn(`  ! Still failing the checks, so it is saved as a draft:`);
    for (const e of failed) console.warn(`    - ${e}`);
  }

  // 5. Store the chosen photos (R2, or the Unsplash hotlink).
  const slug = uniqueSlug(article.title, ctx.posts.map((p) => p.slug));
  const uploaded = [];
  const photoLog = [];
  const urls = new Map();
  const store = async (photo, role, slot) => {
    const result = await materializePhoto(photo, { slug, setup, dryRun });
    urls.set(photo.key, result.url);
    if (result.uploaded) uploaded.push(result.uploaded);
    photoLog.push({ role, ...(slot ? { slot } : {}), key: photo.key, url: result.url, pageUrl: photo.pageUrl, creator: photo.creator, licence: photo.licence });
  };
  let cover = built.cover;
  if (cover) {
    try {
      await store(cover, "cover");
    } catch (error) {
      console.warn(`  ! Cover photo failed (${error.message}); continuing without it.`);
      cover = null;
    }
  }
  if (!cover) console.warn("  ! No cover photo: the news cards will show the default image.");
  const inlineChoices = [];
  for (const choice of built.inline) {
    try {
      await store(choice.candidate, "inline", choice.slot);
      inlineChoices.push(choice);
    } catch (error) {
      console.warn(`  ! Inline photo ${choice.candidate.key} failed (${error.message}); skipped.`);
    }
  }
  // Final HTML with the stored URLs (a photo that failed leaves its slot out).
  const final = buildArticle(
    {
      ...article,
      featured_photo: cover ? cover.key : "",
      inline_photos: inlineChoices.map(({ slot, photo, alt }) => ({ slot, photo, alt })),
    },
    { ...buildOptions, urls },
  );
  const content = final.render.html;
  const words = final.report.wordCount;

  const publishedAt = flags["publish-at"] ? new Date(String(flags["publish-at"])) : now;
  if (Number.isNaN(publishedAt.getTime())) throw new Error(`Invalid --publish-at: ${flags["publish-at"]}`);

  const costUsd = estimateCostUsd(usage, writer.model);
  const row = {
    slug,
    title: article.title.trim(),
    excerpt: final.excerpt,
    content,
    category: article.category,
    featured_image_url: cover ? urls.get(cover.key) : null,
    tags: final.tags,
    primary_keyword: plan.primary_keyword.trim(),
    published_at: publishedAt.toISOString(),
    is_published: !draft && !failed.length,
    reference: {
      uploaded,
      generated: {
        by: "scripts/generate-blog-post.mjs",
        model: writer.model,
        servedBy: usage.servedBy,
        type,
        keyword: plan.primary_keyword,
        keywordId: chosenRow?.id ?? null,
        secondaryKeywords: plan.secondary_keywords,
        angle: plan.angle,
        newsStoryUrl: plan.news_story_url || null,
        sources: sources.map(({ url, title, pageAge }) => ({ url, title, pageAge })),
        photos: photoLog,
        wordCount: words,
        internalLinks: final.render.internalLinks,
        removedLinks: final.render.removedLinks,
        checks: { errors: failed, warnings: final.report.warnings },
        revised: Boolean(log.firstDraft),
        usage,
        costUsd,
        generatedAt: new Date().toISOString(),
      },
    },
  };

  // 6. Save
  let saved = null;
  if (!dryRun) {
    step(`Saving to Supabase (${row.is_published ? "published" : "draft"})…`);
    const supabase = serviceClient();
    const { data, error } = await supabase.from("blog_posts").insert(row).select("id, slug").single();
    if (error) throw new Error(`Insert failed: ${error.message}`);
    saved = data;

    const bySlug = new Map(ctx.posts.filter((p) => isLive(p)).map((p) => [p.slug, p.id]));
    const related = [...new Set(article.related_slugs ?? [])]
      .map((s) => bySlug.get(s))
      .filter((id) => id && id !== saved.id)
      .slice(0, 3);
    if (related.length) {
      const { error: relError } = await supabase
        .from("blog_post_related")
        .insert(related.map((id, i) => ({ post_id: saved.id, related_post_id: id, sort_order: i + 1 })));
      if (relError) console.warn(`  ! Related posts not saved: ${relError.message}`);
    }
  }

  // 7. Log and preview
  fs.mkdirSync(LOG_DIR, { recursive: true });
  const base = path.join(LOG_DIR, `${stamp()}-${slug}`);
  fs.writeFileSync(`${base}.json`, `${JSON.stringify({ ...log, saved, row }, null, 2)}\n`, "utf8");
  fs.writeFileSync(`${base}.html`, previewDocument(row), "utf8");

  // Keep the in-memory lists current so the next post in this run doesn't repeat this one.
  const added = { ...row, id: saved?.id ?? -1 - index, created_at: new Date().toISOString() };
  ctx.posts.unshift(added);
  ctx.used.set(normalizeKeyword(row.primary_keyword), added);

  const tokens = `${usage.input + usage.cacheWrite + usage.cacheRead} in / ${usage.output} out tokens`;
  step(`Done: "${row.title}" (${words} words, ${row.category}) · ${tokens} · ~US$${costUsd.toFixed(2)}`);
  step(`  ${dryRun ? "Not saved (dry run)" : row.is_published ? `${ctx.siteUrl}/news/${slug}` : "Saved as a draft: review and publish it in the admin (Blog Posts)."}`);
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
  const ctx = await loadContext(serviceClient(), flags);
  const now = new Date();
  console.log(`Next --type auto: ${pickAutoType(ctx, now)} · generated posts so far: ${generatedPosts(ctx).length}`);
  console.log("Order = what the planner is offered first: in-season topics, then priority, then search volume.");
  for (const [kind, title] of [
    ["seo", "--type seo (keyword articles)"],
    ["recipe", "--type recipe (recipe keywords; the writer picks a dish itself when none suit)"],
  ]) {
    const all = blogCandidates(ctx, kind, now, { includeOutOfSeason: true });
    const ready = all.filter((c) => c.inSeason !== false);
    const later = all.filter((c) => c.inSeason === false);
    console.log(`\n${title}: ${ready.length} ready now${later.length ? `, ${later.length} out of season` : ""}`);
    for (const c of ready) console.log(`  ${candidateLine(c)}${c.needs_research ? " | research" : ""}`);
    if (later.length) {
      console.log("  Out of season (written when their months come round):");
      for (const c of later) console.log(`    ${candidateLine(c)}`);
    }
  }
  console.log(
    `\nTrends: ${ctx.trends.items.length ? `${ctx.trends.items.length} terms from the run of ${ctx.trends.generatedAt}` : "none yet (npm run seo:keywords -- trends)"}.`,
  );
  console.log(`Internal pages a post may link: ${ctx.pages.length}.`);
}

async function cmdPing(flags) {
  const writer = createBlogWriter({ model: flags.model ?? DEFAULT_MODEL, brandBrief: "(ping)", apiKey: await anthropicApiKey() });
  const result = await writer.ping();
  console.log(`OK: ${result.model} replied "${result.text}"`);
}

/** Clears the site's blog cache (scripts/revalidate-cache.mjs), so published posts show. */
function revalidateBlog() {
  console.log("Clearing the site's blog cache…");
  try {
    execFileSync(process.execPath, [path.join(root, "scripts/revalidate-cache.mjs"), "blog-posts"], { cwd: root, stdio: "inherit" });
  } catch (error) {
    console.warn(
      `  ! Not cleared (${String(error.message).split("\n")[0]}). Run npm run cache:revalidate -- blog-posts, or use Sync with Website in the admin.`,
    );
  }
}

async function cmdGenerate(flags) {
  const count = Math.max(1, Number.parseInt(flags.count ?? "1", 10) || 1);
  if (flags.type && ![...TYPES, "auto"].includes(flags.type)) throw new Error(`--type must be auto, ${TYPES.join(", ")}`);

  const supabase = serviceClient();
  const setup = await loadSeoSetup(root, supabase);
  const { ready: providers, skipped } = availableProviders(flags.photos ?? "auto", setup);
  if (skipped.length) console.log(`Photo libraries skipped: ${skipped.join("; ")}`);
  if (!providers.length) {
    throw new Error("No photo library available. Add a Pexels, Unsplash or Pixabay key in Settings → Blog & SEO, or use --photos catalogue,openverse,wikimedia.");
  }

  const ctx = await loadContext(supabase, flags);
  // --keyword without --type: a keyword in the Recipes category writes a recipe, anything else an SEO article.
  const keywordRow = typeof flags.keyword === "string" ? findKeywordRow(ctx, flags.keyword) : null;
  const requestedType =
    flags.type ?? (flags.keyword ? (keywordRow?.category === RECIPE_CATEGORY ? "recipe" : "seo") : "auto");
  const writer = createBlogWriter({
    model: flags.model ?? DEFAULT_MODEL,
    brandBrief: fs.readFileSync(BRIEF_PATH, "utf8"),
    writingRules: fs.readFileSync(RULES_PATH, "utf8"),
    apiKey: await anthropicApiKey(supabase),
  });
  const mode = flags["dry-run"] ? "dry run" : flags.draft ? "drafts" : "publish";
  console.log(`Writing ${count} post(s) with ${writer.model} · ${mode} · site ${ctx.siteUrl}`);

  const results = [];
  let failed = 0;
  for (let i = 0; i < count; i++) {
    const type = requestedType === "auto" ? pickAutoType(ctx, new Date()) : requestedType;
    try {
      results.push(await generatePost({ ctx, writer, setup, flags, providers, now: new Date(), type, index: i, total: count }));
    } catch (error) {
      failed++;
      console.error(`[${i + 1}/${count}] Failed: ${error.message}`);
    }
  }

  if (results.some((r) => r.saved && r.row.is_published)) revalidateBlog();
  const total = results.reduce((sum, r) => sum + r.costUsd, 0);
  console.log(`Finished: ${results.length} written, ${failed ? `${failed} failed, ` : ""}~US$${total.toFixed(2)} in API usage.`);
  if (failed) process.exitCode = 1;
}

async function main() {
  loadScriptEnv(root);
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
