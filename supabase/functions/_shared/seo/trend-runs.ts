/**
 * Saving and reading trend runs (public.seo_trend_runs, public.seo_trend_items), and the Google Ads
 * client for the saved settings. Used by the admin-seo and automation Edge Functions with the service
 * role. Runtime-neutral: the Supabase client is passed in.
 */
import type { SeoSetup } from "./config.ts";
import { googleAdsClient } from "./google-ads.ts";
import type { KeywordRow, TrendItem } from "./keywords.ts";
import { serviceAccountFrom, type TrendRun } from "./trend-sources.ts";

// deno-lint-ignore no-explicit-any
export type Database = { from(table: string): any };

const KEEP_RUN_DAYS = 120;

/** Saves a trend run with its items, and drops runs older than 120 days. Returns the run's id. */
export async function saveTrendRun(
  service: Database,
  trends: TrendRun,
  { origin, createdBy = null }: { origin: "admin" | "schedule"; createdBy?: string | null },
): Promise<number> {
  const { data: run, error: runError } = await service
    .from("seo_trend_runs")
    .insert({ origin, created_by: createdBy, sources: trends.sources, item_count: trends.items.length })
    .select("id")
    .single();
  if (runError) throw new Error(`Failed to save the trend run: ${runError.message}`);

  for (let i = 0; i < trends.items.length; i += 500) {
    const { error: itemError } = await service
      .from("seo_trend_items")
      .insert(trends.items.slice(i, i + 500).map((item) => ({ ...item, run_id: run.id })));
    if (itemError) throw new Error(`Failed to save the trends: ${itemError.message}`);
  }

  const cutoff = new Date(Date.now() - KEEP_RUN_DAYS * 86_400_000).toISOString();
  const { error: pruneError } = await service.from("seo_trend_runs").delete().lt("created_at", cutoff);
  if (pruneError) console.warn(`Old trend runs not removed: ${pruneError.message}`);
  return run.id as number;
}

/** Every row of a query, past PostgREST's 1000-row limit. `query` must order by a unique column. */
// deno-lint-ignore no-explicit-any
export async function selectAll<T>(query: () => any): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

export function loadKeywords(service: Database): Promise<KeywordRow[]> {
  return selectAll<KeywordRow>(() => service.from("seo_keywords").select("*").order("id", { ascending: true }));
}

/** The latest trend run, or null when there is none. */
export async function loadLatestTrends(
  service: Database,
): Promise<{ id: number; generated_at: string; items: TrendItem[] } | null> {
  const { data: run, error } = await service
    .from("seo_trend_runs")
    .select("id, created_at")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Failed to load the trends: ${error.message}`);
  if (!run) return null;
  const items = await selectAll<TrendItem>(() =>
    service
      .from("seo_trend_items")
      .select("term, source, region, volume, period, growth, growth_year, url, note, date")
      .eq("run_id", run.id)
      .order("id", { ascending: true })
  );
  return { id: run.id, generated_at: run.created_at, items };
}

/** Google Ads refuses symbols, more than 10 words and more than 80 characters. */
export const adsAccepts = (keyword: string) =>
  /^[\p{L}\p{M}\p{N} .'&/+-]+$/u.test(keyword) && keyword.length <= 80 && keyword.split(" ").length <= 10;

/** null when Google Ads is not set up in Settings → Blog & SEO. */
export function adsFor(setup: SeoSetup) {
  return googleAdsClient({
    account: serviceAccountFrom(setup),
    customerId: setup.config.googleAdsCustomerId,
    loginCustomerId: setup.config.googleAdsLoginCustomerId,
    developerToken: setup.keys.googleAdsToken,
  });
}
