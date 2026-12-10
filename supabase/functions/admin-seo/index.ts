/**
 * admin-seo: photo libraries, trends and keyword data for the admin dashboard (the AI assistant's
 * Blog scope, the SEO keywords page and the blog editor). Admins only.
 *
 * Holds the stock photo, YouTube, Pinterest and Google keys (public.ai_settings, service role only;
 * saved through admin-ai's save-config) so they never reach a browser. The shared code it runs is in
 * _shared/seo/, which the command-line tools in scripts/ use too.
 *
 * POST { action: "photos.search", queries: string[1-3], perProvider?, exclude?: string[] }
 *        → { candidates, errors, skipped }      stock photos with small thumbnails to look at
 * POST { action: "photos.lookup", keys: string[≤6] } → { photos, missing }
 * POST { action: "photos.fetch", key }
 *        → Unsplash: { photo, url } (hotlinked; the use is reported to Unsplash, as its terms ask)
 *        → others:   { photo, base64, contentType } (looked up again by key, then downloaded)
 * POST { action: "trends.refresh", sources?: string[] } → { runId, sources, itemCount }
 * POST { action: "keywords.metrics", keywords: string[≤50] } → { location, metrics }   (Google Ads)
 * POST { action: "keywords.ideas", seeds: string[≤10] } → { ideas, adsError }   (Google Ads + autocomplete)
 * POST { action: "site.pages" } → { siteUrl, paths }   English paths in the live sitemap.xml
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { requireAdmin } from "../_shared/auth.ts";
import { handleCors, jsonResponse } from "../_shared/cors.ts";
import { createServiceClient } from "../_shared/supabase.ts";
import { loadAiSettings, seoSetup } from "../_shared/ai/settings.ts";
import { readyStockProviders, type SeoSetup, TREND_SOURCES } from "../_shared/seo/config.ts";
import { googleAdsClient, type KeywordMetrics } from "../_shared/seo/google-ads.ts";
import { normalizeKeyword, trendSeeds } from "../_shared/seo/keywords.ts";
import { fetchSitemapPaths } from "../_shared/seo/sitemap.ts";
import {
  downloadPhoto,
  lookupPhoto,
  type PhotoCandidate,
  type PhotoKeys,
  reportUnsplashDownload,
  searchPhotos,
  type StockOptions,
} from "../_shared/seo/stock-photos.ts";
import { autocomplete, collectTrends, serviceAccountFrom } from "../_shared/seo/trend-sources.ts";

const MAX_BODY_BYTES = 64 * 1024;
const TREND_RUN_DAYS = 120;

class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Invalid request body");
  return value as Record<string, unknown>;
}

function stringList(value: unknown, name: string, max: number, maxLength = 120): string[] {
  if (!Array.isArray(value)) throw new RequestError(`${name} must be a list`);
  const items = value
    .map((item) => String(item ?? "").replace(/\s+/g, " ").trim().slice(0, maxLength))
    .filter(Boolean);
  if (items.length > max) throw new RequestError(`${name}: at most ${max}`);
  return [...new Set(items)];
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function stockOptions(setup: SeoSetup): StockOptions {
  const keys: PhotoKeys = {
    pexels: setup.keys.pexels,
    unsplash: setup.keys.unsplash,
    pixabay: setup.keys.pixabay,
    unsplashAppName: setup.config.unsplashAppName,
  };
  return { keys };
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

async function photosSearch(setup: SeoSetup, body: Record<string, unknown>) {
  const queries = stringList(body.queries, "queries", 3, 80);
  if (!queries.length) throw new RequestError("queries: give 1-3 searches");
  const perProvider = Math.min(Math.max(Math.round(Number(body.perProvider) || 4), 1), 8);
  const exclude = new Set(body.exclude === undefined ? [] : stringList(body.exclude, "exclude", 200, 80));
  const { ready, skipped } = readyStockProviders(setup);
  const options = stockOptions(setup);

  const seen = new Set<string>();
  const candidates: PhotoCandidate[] = [];
  const errors: string[] = [];
  for (const query of queries) {
    const result = await searchPhotos(query, { providers: ready, perProvider, exclude, ...options });
    for (const c of result.candidates) {
      if (seen.has(c.key)) continue;
      seen.add(c.key);
      candidates.push(c);
    }
    errors.push(...result.errors.map((e) => `${query}: ${e}`));
  }
  return { candidates, errors, skipped };
}

async function photosLookup(setup: SeoSetup, body: Record<string, unknown>) {
  const keys = stringList(body.keys, "keys", 6, 80);
  const options = stockOptions(setup);
  const photos: PhotoCandidate[] = [];
  const missing: string[] = [];
  await Promise.all(
    keys.map(async (key) => {
      try {
        const photo = await lookupPhoto(key, options);
        if (photo) photos.push(photo);
        else missing.push(key);
      } catch (err) {
        missing.push(`${key} (${err instanceof Error ? err.message : err})`);
      }
    }),
  );
  return { photos, missing };
}

async function photosFetch(setup: SeoSetup, body: Record<string, unknown>) {
  const key = String(body.key ?? "").trim();
  const options = stockOptions(setup);
  const photo = await lookupPhoto(key, options);
  if (!photo) throw new RequestError(`Photo ${key} is not available any more (or not a stock photo).`, 404);
  if (photo.provider === "unsplash") {
    try {
      await reportUnsplashDownload(photo, options);
    } catch (err) {
      console.warn(`[admin-seo] Unsplash download report failed: ${err instanceof Error ? err.message : err}`);
    }
    return { photo, url: photo.hotlinkUrl };
  }
  if (!photo.sourceUrl) throw new RequestError(`Photo ${key} has no file to download.`, 502);
  const { bytes, contentType } = await downloadPhoto(photo.sourceUrl);
  return { photo, base64: toBase64(bytes), contentType };
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

async function trendsRefresh(service: SupabaseClient, userId: string, setup: SeoSetup, body: Record<string, unknown>) {
  const names = body.sources === undefined ? undefined : stringList(body.sources, "sources", TREND_SOURCES.length, 40);
  const unknown = (names ?? []).filter((name) => !(TREND_SOURCES as readonly string[]).includes(name));
  if (unknown.length) throw new RequestError(`Unknown trend source: ${unknown.join(", ")}`);
  const { data: rows, error } = await service
    .from("seo_keywords")
    .select("keyword, language, priority, keyword_group, category, status")
    .order("id");
  if (error) throw new Error(`Failed to load keywords: ${error.message}`);
  const trends = await collectTrends({ names, setup, seeds: trendSeeds(rows ?? []) });

  const { data: run, error: runError } = await service
    .from("seo_trend_runs")
    .insert({ origin: "admin", created_by: userId, sources: trends.sources, item_count: trends.items.length })
    .select("id")
    .single();
  if (runError) throw new Error(`Failed to save the trend run: ${runError.message}`);

  for (let i = 0; i < trends.items.length; i += 500) {
    const { error: itemError } = await service
      .from("seo_trend_items")
      .insert(trends.items.slice(i, i + 500).map((item) => ({ ...item, run_id: run.id })));
    if (itemError) throw new Error(`Failed to save the trends: ${itemError.message}`);
  }

  const cutoff = new Date(Date.now() - TREND_RUN_DAYS * 86_400_000).toISOString();
  const { error: pruneError } = await service.from("seo_trend_runs").delete().lt("created_at", cutoff);
  if (pruneError) console.warn(`[admin-seo] Old trend runs not removed: ${pruneError.message}`);

  return { runId: run.id, sources: trends.sources, itemCount: trends.items.length };
}

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------

/** Google Ads refuses symbols, more than 10 words and more than 80 characters. */
const adsAccepts = (keyword: string) =>
  /^[\p{L}\p{M}\p{N} .'&/+-]+$/u.test(keyword) && keyword.length <= 80 && keyword.split(" ").length <= 10;

function adsFor(setup: SeoSetup) {
  return googleAdsClient({
    account: serviceAccountFrom(setup),
    customerId: setup.config.googleAdsCustomerId,
    loginCustomerId: setup.config.googleAdsLoginCustomerId,
    developerToken: setup.keys.googleAdsToken,
  });
}

async function keywordsMetrics(setup: SeoSetup, body: Record<string, unknown>) {
  const keywords = stringList(body.keywords, "keywords", 50, 80).filter(adsAccepts);
  const ads = adsFor(setup);
  if (!ads) {
    throw new RequestError(
      "Google Ads is not set up: add the Google service account and the Ads customer id in Settings → Blog & SEO.",
    );
  }
  const location = setup.config.googleAdsLocation;
  const metrics: KeywordMetrics[] = keywords.length ? await ads.volumes(keywords, await ads.location(location)) : [];
  return { location, metrics };
}

async function keywordsIdeas(setup: SeoSetup, body: Record<string, unknown>) {
  const seeds = stringList(body.seeds, "seeds", 10, 80);
  if (!seeds.length) throw new RequestError("seeds: give 1-10 phrases");
  const ideas = new Map<
    string,
    { keyword: string; source: "ads" | "autocomplete"; seed: string; volume: number | null; competition: string }
  >();
  let adsError: string | null = null;

  const ads = adsFor(setup);
  if (ads) {
    try {
      const location = await ads.ideas({
        keywords: seeds.filter(adsAccepts),
        location: await ads.location(setup.config.googleAdsLocation),
        limit: 100,
      });
      for (const idea of location) {
        const key = normalizeKeyword(idea.keyword);
        ideas.set(key, {
          keyword: idea.keyword,
          source: "ads",
          seed: seeds.join(", "),
          volume: idea.volume === "" ? null : Number(idea.volume),
          competition: idea.competition,
        });
      }
    } catch (err) {
      adsError = err instanceof Error ? err.message : String(err);
    }
  } else {
    adsError = "Google Ads is not set up, so there are no search volumes.";
  }

  for (const seed of seeds) {
    for (const phrase of await autocomplete(seed)) {
      const key = normalizeKeyword(phrase);
      if (!ideas.has(key)) {
        ideas.set(key, { keyword: phrase, source: "autocomplete", seed, volume: null, competition: "" });
      }
    }
  }
  return {
    ideas: [...ideas.values()].sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1)).slice(0, 150),
    adsError,
  };
}

// ---------------------------------------------------------------------------
// Site
// ---------------------------------------------------------------------------

async function siteUrl(service: SupabaseClient): Promise<string> {
  const { data } = await service.from("settings").select("key, value");
  const row = (data ?? []).find((r) => String(r.key).trim().toLowerCase() === "site_url");
  const raw = String(row?.value || Deno.env.get("SITE_URL") || "https://saigonexpress.com.au").trim();
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new RequestError(`The site_url setting is not a web address: ${raw}`);
  }
  if (url.protocol !== "https:") throw new RequestError("The site_url setting must start with https://");
  return url.origin;
}

async function sitePages(service: SupabaseClient) {
  const origin = await siteUrl(service);
  return { siteUrl: origin, paths: await fetchSitemapPaths(origin) };
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  try {
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_BODY_BYTES) throw new RequestError("Request too large", 413);
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new RequestError("Invalid JSON body");
    }
    const body = asRecord(raw);
    const service = createServiceClient();

    if (body.action === "site.pages") return jsonResponse(await sitePages(service));

    const setup = seoSetup(await loadAiSettings(service));
    switch (body.action) {
      case "photos.search":
        return jsonResponse(await photosSearch(setup, body));
      case "photos.lookup":
        return jsonResponse(await photosLookup(setup, body));
      case "photos.fetch":
        return jsonResponse(await photosFetch(setup, body));
      case "trends.refresh":
        return jsonResponse(await trendsRefresh(service, auth.userId, setup, body));
      case "keywords.metrics":
        return jsonResponse(await keywordsMetrics(setup, body));
      case "keywords.ideas":
        return jsonResponse(await keywordsIdeas(setup, body));
      default:
        throw new RequestError("Unknown action");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    const status = err instanceof RequestError ? err.status : 500;
    if (status >= 500) console.error(`[admin-seo] Error (admin ${auth.userId}):`, err);
    return jsonResponse({ error: message }, status);
  }
});
