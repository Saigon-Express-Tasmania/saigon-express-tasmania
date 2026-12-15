#!/usr/bin/env node
/**
 * Writes blog posts for /news with Claude, illustrates them with photos of our own products and free
 * stock photos (Pexels, Unsplash, Pixabay, Openverse, Wikimedia Commons — no AI images) and saves them
 * to Supabase. A published post clears the site's blog cache (npm run cache:revalidate -- blog-posts),
 * so it shows on the site straight away.
 *
 * The admin AI assistant's Blog scope writes posts the same way: the writing rules
 * (scripts/blog-writing-rules.md), the markdown → HTML step and the checks (supabase/functions/_shared/blog/), the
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
 * After writing, code checks the article (supabase/functions/_shared/blog/checks.ts: keyword placement, length, links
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

import { previewDocument } from "../supabase/functions/_shared/blog/article.ts";
import {
  BLOG_POST_COLUMNS,
  BLOG_PRODUCT_COLUMNS,
  BLOG_PRODUCT_TYPES,
  blogCandidates,
  blogPostRow,
  buildArticle,
  buildBlogContext,
  candidatesByKey,
  CATALOGUE_HEADING,
  checkPlanKeyword,
  findKeywordRow,
  generatedPosts,
  pickAutoType,
  pickCatalogue,
  planInput,
  postSlug,
  relatedPostIds,
  shownPhotos,
  siteUrlSetting,
  stockPhotoGroups,
  storePhotos,
  TYPES,
  usedPhotoKeys,
  writeLinks,
} from "../supabase/functions/_shared/blog/pipeline.ts";
import { candidateLine, normalizeKeyword, RECIPE_CATEGORY } from "../supabase/functions/_shared/seo/keywords.ts";
import { fetchSitemapPaths } from "../supabase/functions/_shared/seo/sitemap.ts";
import { DEFAULT_MODEL, createBlogWriter, createUsage, estimateCostUsd } from "./lib/blog-ai.mjs";
import {
  anthropicApiKey,
  loadKeywordTable,
  loadLatestTrends,
  loadScriptEnv,
  loadSeoSetup,
  serviceClient,
} from "./lib/keyword-store.mjs";
import { availableProviders, catalogueCandidates, materializePhoto, searchStock, thumbnailBlock } from "./lib/stock-photos.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const LOG_DIR = path.join(root, "refs/blog-generator");
const BRIEF_PATH = path.join(root, "scripts/blog-brand-brief.md");
const RULES_PATH = path.join(root, "scripts/blog-writing-rules.md");
const TRENDS_FILE = path.join(root, "refs/seo-trends/latest.json");
// --skip-keywords is accepted and ignored: runs no longer pull keywords first.
const BOOLEAN_FLAGS = new Set(["draft", "dry-run", "research", "skip-keywords", "help"]);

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

async function loadContext(supabase, flags) {
  const [posts, settings, products] = await withRetry(() =>
    Promise.all([
      supabase.from("blog_posts").select(BLOG_POST_COLUMNS).order("created_at", { ascending: false }),
      supabase.from("settings").select("key, value"),
      supabase
        .from("products")
        .select(BLOG_PRODUCT_COLUMNS)
        .in("product_type", BLOG_PRODUCT_TYPES)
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

  const siteUrl = String(
    flags["site-url"] ??
      process.env.BLOG_SITE_URL ??
      (siteUrlSetting(settings.data ?? []) || process.env.NEXT_PUBLIC_SITE_URL || "https://saigonexpress.com.au"),
  ).replace(/\/+$/, "");

  const postList = posts.data ?? [];
  restoreGeneratedFromLogs(postList);

  let sitemapPaths = [];
  try {
    sitemapPaths = await fetchSitemapPaths(siteUrl);
  } catch (error) {
    console.warn(`  ! ${siteUrl}/sitemap.xml not read (${error.message}); internal links are checked against the database only.`);
  }
  return buildBlogContext({
    posts: postList,
    products: products.data ?? [],
    keywords,
    siteUrl,
    sitemapPaths,
    trends: await loadTrends(supabase),
  });
}

/** The latest trend run: from the database, else refs/seo-trends/latest.json. */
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
  return run;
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

// ---------------------------------------------------------------------------
// One post
// ---------------------------------------------------------------------------

async function generatePost({ ctx, writer, setup, flags, providers, now, type, index, total }) {
  const dryRun = Boolean(flags["dry-run"]);
  const keyword = typeof flags.keyword === "string" ? flags.keyword.trim() : "";
  const topic = typeof flags.topic === "string" ? flags.topic.trim() : "";
  const usage = createUsage();
  const log = { startedAt: new Date().toISOString(), type, model: writer.model, flags };
  const step = (text) => console.log(`[${index + 1}/${total}] ${text}`);
  const warn = (text) => console.warn(`  ! ${text}`);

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
  const { candidates, input } = planInput(ctx, { type, now, keyword, topic });
  if (type === "seo" && !keyword && !candidates.length) {
    throw new Error("Every in-season blog keyword has been used. Add some on the admin's SEO keywords page, or pass --keyword or --type recipe/news.");
  }
  step("Planning…");
  let plan = await writer.plan({ ...input, researchNotes: research?.notes ?? "", usage });
  step(`  keyword: "${plan.primary_keyword}" · ${plan.category} · ${plan.working_title}`);
  const chosen = checkPlanKeyword(ctx, plan, candidates);
  if (chosen.taken && !keyword) {
    throw new Error(
      `"${plan.primary_keyword}" is already the keyword of /news/${chosen.taken.slug}. Run again, or pass --keyword or --topic.`,
    );
  }
  for (const w of chosen.warnings) warn(w);
  // The chosen keyword asks for current facts: research it, then plan again with the notes.
  if (!research && chosen.row?.needs_research) {
    await doResearch(plan.primary_keyword);
    step("Planning again with the research…");
    plan = await writer.plan({ ...input, keyword: plan.primary_keyword, candidateLines: [], researchNotes: research.notes, usage });
  }
  log.plan = plan;

  // 3. Photos: the stock libraries per brief, then our own product photos that match the subject.
  const stockProviders = providers.filter((p) => p !== "catalogue");
  let photoGroups = [];
  if (stockProviders.length) {
    step(`Searching photos (${stockProviders.join(", ")})…`);
    const exclude = usedPhotoKeys(ctx);
    photoGroups = await stockPhotoGroups(
      plan.photo_briefs,
      (query) => searchStock(query, { providers: stockProviders, perProvider: 4, exclude, setup }),
      { onError: warn, onBrief: (query, found) => step(`  "${query}": ${found} candidates`) },
    );
  }
  if (providers.includes("catalogue")) {
    const { candidates: own, dropped } = await catalogueCandidates(pickCatalogue(ctx.catalogue, plan), ctx.catalogueThumbs);
    photoGroups.push({ heading: CATALOGUE_HEADING, candidates: own });
    step(`  Our product photos: ${own.length ? own.map((c) => c.title).join(", ") : "none match"}`);
    if (dropped.length) warn(`Product photos left out: ${dropped.join("; ")}`);
  }
  // The writer looks at each candidate, not only its description.
  const candidateMap = candidatesByKey(photoGroups);
  const images = new Map(await Promise.all([...candidateMap.values()].map(async (c) => [c.key, await thumbnailBlock(c)])));
  const shownGroups = shownPhotos(photoGroups, images);
  log.photoGroups = shownGroups.map((g) => ({ ...g, candidates: g.candidates.map(({ key, line, image }) => ({ key, line, seen: Boolean(image) })) }));

  // 4. Write, check, and revise once if the checks find errors.
  step(`Writing (${[...images.values()].filter(Boolean).length} photos to look at)…`);
  const { article: firstDraft, messages } = await writer.write({
    type,
    now,
    planResult: plan,
    researchNotes: research?.notes ?? "",
    photoGroups: shownGroups,
    existingPosts: ctx.posts,
    links: writeLinks(ctx, plan),
    usage,
  });
  let article = firstDraft;
  const buildOptions = { candidateMap, ctx, research, primaryKeyword: plan.primary_keyword, type };
  let built = buildArticle(article, buildOptions);
  if (built.report.errors.length) {
    step(`Checks found ${built.report.errors.length} problem(s); revising…`);
    for (const e of built.report.errors) console.warn(`  - ${e}`);
    log.firstDraft = { article, errors: built.report.errors };
    article = await writer.revise({ messages, article, problems: [...built.report.errors, ...built.notes], usage });
    built = buildArticle(article, buildOptions);
  }
  log.article = article;
  for (const note of built.notes) warn(note);
  for (const w of built.report.warnings) console.warn(`  ~ ${w}`);
  if (built.render.removedLinks.length) {
    warn(`Links removed (not a page of ours or a research source): ${built.render.removedLinks.join(", ")}`);
  }
  const failed = built.report.errors;
  if (failed.length) {
    warn("Still failing the checks, so it is saved as a draft:");
    for (const e of failed) console.warn(`    - ${e}`);
  }

  // 5. Store the chosen photos (R2, or the Unsplash hotlink) and build the final HTML with their URLs.
  const publishedAt = flags["publish-at"] ? new Date(String(flags["publish-at"])) : now;
  if (Number.isNaN(publishedAt.getTime())) throw new Error(`Invalid --publish-at: ${flags["publish-at"]}`);
  const slug = postSlug(ctx, article);
  const stored = await storePhotos(article, built, buildOptions, (photo) => materializePhoto(photo, { slug, setup, dryRun }), warn);
  const row = blogPostRow({
    by: "scripts/generate-blog-post.mjs",
    slug,
    type,
    plan,
    article,
    research,
    keywordRow: chosen.row,
    stored,
    errors: failed,
    revised: Boolean(log.firstDraft),
    usage,
    model: writer.model,
    publishedAt,
    draft: Boolean(flags.draft),
  });

  // 6. Save
  let saved = null;
  if (!dryRun) {
    step(`Saving to Supabase (${row.is_published ? "published" : "draft"})…`);
    const supabase = serviceClient();
    const { data, error } = await supabase.from("blog_posts").insert(row).select("id, slug").single();
    if (error) throw new Error(`Insert failed: ${error.message}`);
    saved = data;

    const related = relatedPostIds(ctx, article, saved.id);
    if (related.length) {
      const { error: relError } = await supabase
        .from("blog_post_related")
        .insert(related.map((id, i) => ({ post_id: saved.id, related_post_id: id, sort_order: i + 1 })));
      if (relError) warn(`Related posts not saved: ${relError.message}`);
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

  const costUsd = estimateCostUsd(usage, writer.model);
  const words = row.reference.generated.wordCount;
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
