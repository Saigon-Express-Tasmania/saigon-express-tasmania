/**
 * The automation's runs (public.automation_runs), one step at a time. An Edge Function call may only
 * last a couple of minutes, so a post is written over several calls; what each step made is kept in
 * the run's `state` for the next one.
 *
 *   seo_keywords  trends -> pick -> volumes (only with Google Ads)
 *   blog_week     queues one blog_post per free publishing slot
 *   blog_post     research (news, or a topic that needs facts) -> plan -> photos -> write -> revise -> save
 *   blog_live     at publishing time, clears the website's blog cache
 *
 * Everything outside (database, Claude, R2, image sizes, the clock) is passed in, so the tests run
 * this code without a network. Runtime-neutral (Deno, Node).
 */
import { postKeyword } from "../blog/pipeline.ts";
import { BRAND_BRIEF } from "../blog/rules.generated.ts";
import { addUsage, createCaller, createUsage, DEFAULT_MODEL, estimateCostUsd, type Usage } from "../blog/writer.ts";
import type { SeoSetup } from "../seo/config.ts";
import { trendSeeds } from "../seo/keywords.ts";
import { hobartIsoDate } from "../seo/season.ts";
import { adsAccepts, adsFor, loadKeywords, loadLatestTrends, saveTrendRun, selectAll } from "../seo/trend-runs.ts";
import { autocomplete, collectTrends } from "../seo/trend-sources.ts";
import { gatherPhrases, pickKeywords, uncoveredPhrases, volumeUpdates, weeklySeeds } from "./keywords.ts";
import { parseKeywordOptions } from "./options.ts";
import { postStep, weekStep } from "./posts.ts";
import {
  callLogger,
  checkBudget,
  type Deps,
  FinalError,
  plural,
  requireClaude,
  type Run,
  siteAddress,
  type StepResult,
  stillRunning,
} from "./runs.ts";

/** Goes at one step: the first, and one more after an error or a call that never came back. */
const MAX_ATTEMPTS = 2;
const RETRY_AFTER_MS = 2 * 60_000;

const STEPS: Record<Run["kind"], (deps: Deps, run: Run, usage: Usage) => Promise<StepResult>> = {
  seo_keywords: keywordStep,
  blog_week: weekStep,
  blog_post: postStep,
  blog_live: liveStep,
};

// ---------------------------------------------------------------------------
// Running a step
// ---------------------------------------------------------------------------

/** Does one step of a claimed run and saves the result. Never throws. */
export async function runStep(deps: Deps, run: Run): Promise<void> {
  run.state ??= {};
  const usage: Usage = (run.state.usage ??= createUsage());
  const progress = () => ({ state: run.state, cost_usd: estimateCostUsd(usage, DEFAULT_MODEL) });
  try {
    if (run.attempts > MAX_ATTEMPTS) {
      throw new FinalError(`The step "${run.step || "start"}" stopped twice without an answer.`);
    }
    const result = await STEPS[run.kind](deps, run, usage);
    await saveRun(deps, run, {
      ...progress(),
      attempts: 0,
      lease_until: null,
      error: null,
      ...(result.note === undefined ? {} : { note: result.note.slice(0, 1000) }),
      ...(result.postId === undefined ? {} : { post_id: result.postId }),
      ...(result.publishAt === undefined ? {} : { publish_at: result.publishAt }),
      ...(result.next
        ? { step: result.next }
        : result.waitUntil
        ? { status: "queued", not_before: result.waitUntil.toISOString() }
        : { status: "done", finished_at: deps.now().toISOString() }),
    });
  } catch (error) {
    const message = deps.signal.aborted ? "It took too long." : error instanceof Error ? error.message : String(error);
    console.error(`[automation] Run ${run.id} (${run.kind}, ${run.step || "start"}, go ${run.attempts}): ${message}`);
    const retry = !(error instanceof FinalError) && run.attempts < MAX_ATTEMPTS;
    try {
      await saveRun(deps, run, {
        ...progress(),
        error: message.slice(0, 1000),
        lease_until: null,
        ...(retry
          ? { not_before: new Date(deps.now().getTime() + RETRY_AFTER_MS).toISOString() }
          : { status: "failed", finished_at: deps.now().toISOString() }),
      });
    } catch (saveError) {
      console.error(`[automation] Run ${run.id} not saved:`, saveError);
    }
  }
}

/** Updates the run, unless an admin stopped it meanwhile. */
async function saveRun(deps: Deps, run: Run, values: Record<string, unknown>): Promise<void> {
  const { error } = await deps.service.from("automation_runs").update(values).eq("id", run.id).eq("status", "running");
  if (error) throw new Error(`Progress not saved: ${error.message}`);
}

// ---------------------------------------------------------------------------
// seo_keywords
// ---------------------------------------------------------------------------

async function keywordStep(deps: Deps, run: Run, usage: Usage): Promise<StepResult> {
  const { service, setup } = deps;
  const now = deps.now();
  if (!run.step) {
    await checkBudget(deps);
    requireClaude(deps);
  }
  const keywords = await loadKeywords(service);

  if (!run.step) {
    const trends = await collectTrends({ setup, seeds: trendSeeds(keywords) });
    if (!trends.items.length) return { next: "pick", note: "No trend source answered" };
    await saveTrendRun(service, trends, { origin: "schedule" });
    // The Facebook assistant and fbposter read their trends here.
    const { error } = await service.from("fb_trend_snapshots").insert({ ...trends, origin: "edge", created_by: null });
    if (error) console.warn(`[automation] Trends not saved for Facebook: ${error.message}`);
    return { next: "pick", note: `${plural(trends.items.length, "trend")} collected` };
  }

  if (run.step === "pick") {
    const [schedule, trends, products, stores, posts] = await Promise.all([
      service.from("automation_schedules").select("options").eq("task", "seo_keywords").maybeSingle(),
      loadLatestTrends(service),
      service
        .from("products")
        .select("name, category, product_type")
        .in("product_type", ["alacarte", "catering"])
        .eq("is_available", true)
        .eq("is_published", true)
        .limit(1000),
      service.from("store_locations").select("name, suburb").eq("is_active", true),
      selectAll<{ slug: string; title: string; primary_keyword: string | null; reference: unknown }>(() =>
        service.from("blog_posts").select("id, slug, title, primary_keyword, reference").order("id")
      ),
    ]);
    if (schedule.error) throw new Error(`The schedule could not be read: ${schedule.error.message}`);
    if (products.error) throw new Error(`The menu could not be read: ${products.error.message}`);
    if (stores.error) throw new Error(`The stores could not be read: ${stores.error.message}`);

    const seeds = weeklySeeds(keywords, now);
    const suggestions: Array<{ seed: string; phrases: string[] }> = [];
    for (let i = 0; i < seeds.length; i += 4) {
      const some = seeds.slice(i, i + 4).map(async (seed) => ({ seed, phrases: await autocomplete(seed) }));
      suggestions.push(...await Promise.all(some));
    }
    const phrases = gatherPhrases({
      trends: trends?.items ?? [],
      suggestions,
      ads: await adsIdeas(setup, seeds),
      uncovered: uncoveredPhrases({ products: products.data ?? [], stores: stores.data ?? [] }, keywords),
      keywords,
      postKeywords: posts.map(postKeyword).filter(Boolean),
    });
    const next = adsFor(setup) ? "volumes" : undefined;
    if (!phrases.length) return { next, note: "Nothing new to add this week" };

    const { rows, rejected } = await pickKeywords({
      call: createCaller({
        client: requireClaude(deps),
        model: DEFAULT_MODEL,
        system: `You look after the search keywords of Saigon Express Tasmania, a group of Vietnamese restaurants in Hobart, Tasmania, Australia.\n\n<brand_brief>\n${BRAND_BRIEF.trim()}\n</brand_brief>`,
        onCall: callLogger(deps, run),
      }),
      phrases,
      keywords,
      posts,
      count: parseKeywordOptions(schedule.data?.options).count,
      now,
      signal: deps.signal,
      onMessage: (message) => addUsage(usage, message),
    });
    if (rejected.length) console.log(`[automation] Keywords not added: ${rejected.join("; ")}`);
    if (!rows.length) return { next, note: `Nothing worth adding among ${plural(phrases.length, "phrase")}` };
    if (!(await stillRunning(deps, run))) return {};

    const { data: added, error } = await service
      .from("seo_keywords")
      .upsert(rows, { onConflict: "normalized,language", ignoreDuplicates: true })
      .select("keyword");
    if (error) throw new Error(`Keywords not saved: ${error.message}`);
    const names = ((added ?? []) as Array<{ keyword: string }>).map((r) => r.keyword);
    return { next, note: `${plural(names.length, "keyword")} added: ${names.join(", ")}` };
  }

  if (run.step === "volumes") {
    const ads = adsFor(setup);
    if (!ads) return {};
    const asked = [...new Set(keywords.map((r) => r.keyword.toLowerCase()).filter(adsAccepts))];
    const results = await ads.volumes(asked, await ads.location(setup.config.googleAdsLocation));
    const updates = volumeUpdates(keywords, results, await ads.currency(), hobartIsoDate(now));
    for (let i = 0; i < updates.length; i += 200) {
      const { error } = await service.from("seo_keywords").upsert(updates.slice(i, i + 200), { onConflict: "id" });
      if (error) throw new Error(`Search volumes not saved: ${error.message}`);
    }
    return { note: `${run.note}. Search volumes updated for ${plural(updates.length, "keyword")}` };
  }
  throw new FinalError(`Unknown step "${run.step}".`);
}

/** Google Ads' ideas for our site and this week's dishes. None when it is not connected or fails. */
async function adsIdeas(setup: SeoSetup, seeds: string[]) {
  const ads = adsFor(setup);
  if (!ads) return [];
  try {
    const location = await ads.location(setup.config.googleAdsLocation);
    const ours = await ads.ideas({ site: setup.config.siteDomain, location, limit: 200 });
    const related = await ads.ideas({ keywords: seeds.filter(adsAccepts), location, limit: 200 });
    return [...ours, ...related];
  } catch (error) {
    console.warn(`[automation] Google Ads ideas: ${(error as Error).message}`);
    return [];
  }
}

// ---------------------------------------------------------------------------
// blog_live
// ---------------------------------------------------------------------------

/**
 * A scheduled post is visible from its publishing time, but the website keeps its lists for up to an
 * hour: clear its blog cache (which also tells Bing and others about the post, through IndexNow).
 */
async function liveStep(deps: Deps, run: Run): Promise<StepResult> {
  const { service } = deps;
  const { data: post, error } = await service
    .from("blog_posts")
    .select("id, title, is_published, published_at")
    .eq("id", run.post_id ?? 0)
    .maybeSingle();
  if (error) throw new Error(`The post could not be read: ${error.message}`);
  if (!post) return { note: "The post was deleted" };
  if (!post.is_published) return { note: `"${post.title}" is a draft` };
  const at = post.published_at ? new Date(post.published_at) : deps.now();
  // Someone moved it to a later date.
  if (at.getTime() > deps.now().getTime() + 30_000) {
    return { waitUntil: at, publishAt: at.toISOString(), note: `"${post.title}"` };
  }
  if (!deps.revalidateSecret) {
    return { note: `"${post.title}" is live, but can take an hour to show: the cache-clearing key is not set` };
  }
  const { data: settings, error: settingsError } = await service.from("settings").select("key, value");
  if (settingsError) throw new Error(`The settings could not be read: ${settingsError.message}`);
  const siteUrl = siteAddress(settings ?? []);
  if (!siteUrl.startsWith("https://")) throw new FinalError("The site_url setting must start with https://.");
  const response = await deps.fetch(`${siteUrl}/api/revalidate`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-revalidate-token": deps.revalidateSecret },
    body: JSON.stringify({ tags: ["blog-posts"] }),
    signal: AbortSignal.timeout(60_000),
  });
  await response.body?.cancel();
  if (!response.ok) throw new Error(`The website answered ${response.status} when asked to clear its blog cache.`);
  return { note: `"${post.title}" is live` };
}
