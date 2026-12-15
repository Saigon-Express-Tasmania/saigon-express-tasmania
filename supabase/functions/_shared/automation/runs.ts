/**
 * What the automation's steps share: the run, what they are given from outside, the monthly limit and
 * the website's data. Runtime-neutral (Deno, Node).
 */
import {
  BLOG_POST_COLUMNS,
  BLOG_PRODUCT_COLUMNS,
  BLOG_PRODUCT_TYPES,
  type BlogContext,
  type BlogPostRow,
  type BlogProductRow,
  buildBlogContext,
  siteUrlSetting,
} from "../blog/pipeline.ts";
import { addUsage, type AnthropicClient, createUsage, estimateCostUsd, type WriterCall } from "../blog/writer.ts";
import type { SeoSetup } from "../seo/config.ts";
import { fetchSitemapPaths } from "../seo/sitemap.ts";
import { type Database, loadKeywords, loadLatestTrends, selectAll } from "../seo/trend-runs.ts";
import { type BlogOptions, parseBlogOptions } from "./options.ts";
import { monthStart } from "./slots.ts";

// deno-lint-ignore no-explicit-any
export type Json = any;

/** One row of public.automation_runs. */
export type Run = {
  id: number;
  kind: "seo_keywords" | "blog_week" | "blog_post" | "blog_live";
  trigger: "schedule" | "manual";
  status: string;
  input: Json;
  step: string;
  state: Json;
  note: string;
  attempts: number;
  publish_at: string | null;
  parent_id: number | null;
  post_id: number | null;
  created_by: string | null;
};

export type Deps = {
  /** The service-role Supabase client. */
  service: Database;
  setup: SeoSetup;
  /** null when no Anthropic key is saved. */
  claude: AnthropicClient | null;
  /** Stores a file on the CDN and returns its address; null when the R2 secrets are missing. */
  upload: ((path: string, bytes: Uint8Array, contentType: string) => Promise<string>) | null;
  imageSize: (bytes: Uint8Array) => { width: number; height: number } | null;
  /** The website's CACHE_REVALIDATE_SECRET. */
  revalidateSecret: string | null;
  logCall: (run: Run, call: WriterCall, costUsd: number) => Promise<void>;
  now: () => Date;
  /** Ends a step's slow calls before the platform ends the whole function. */
  signal: AbortSignal;
  fetch: typeof fetch;
};

/** What a step leaves behind. Without `next` or `waitUntil` the run is finished. */
export type StepResult = {
  next?: string;
  /** Do the same step again at this time (a post was moved to a later date). */
  waitUntil?: Date;
  note?: string;
  postId?: number;
  publishAt?: string;
};

/** A problem that trying again won't solve. */
export class FinalError extends Error {}

export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function requireClaude(deps: Deps): AnthropicClient {
  if (!deps.claude) throw new FinalError("No Anthropic API key is set. Add one in Settings → AI assistant.");
  return deps.claude;
}

/** false once an admin has stopped the run. */
export async function stillRunning(deps: Deps, run: Run): Promise<boolean> {
  const { data, error } = await deps.service.from("automation_runs").select("status").eq("id", run.id).maybeSingle();
  if (error) throw new Error(`The run could not be read: ${error.message}`);
  return data?.status === "running";
}

/** Logs each of a run's model calls with its own cost. */
export const callLogger = (deps: Deps, run: Run) => async (call: WriterCall): Promise<void> => {
  const usage = createUsage();
  if (call.message) addUsage(usage, call.message);
  try {
    await deps.logCall(run, call, estimateCostUsd(usage, call.model));
  } catch (error) {
    console.error(`[automation] Call not logged: ${(error as Error).message}`);
  }
};

export async function blogSchedule(deps: Deps): Promise<{ options: BlogOptions; nextRunAt: Date | null }> {
  const { data, error } = await deps.service
    .from("automation_schedules")
    .select("options, next_run_at")
    .eq("task", "blog_posts")
    .maybeSingle();
  if (error) throw new Error(`The schedule could not be read: ${error.message}`);
  return {
    options: parseBlogOptions(data?.options),
    nextRunAt: data?.next_run_at ? new Date(data.next_run_at) : null,
  };
}

/** Stops a run from starting once this month's runs have cost the limit. */
export async function checkBudget(deps: Deps): Promise<void> {
  const { options } = await blogSchedule(deps);
  if (!options.monthlyBudgetUsd) return;
  const rows = await selectAll<{ cost_usd: number | string }>(() =>
    deps.service
      .from("automation_runs")
      .select("id, cost_usd")
      .gte("created_at", monthStart(deps.now()).toISOString())
      .gt("cost_usd", 0)
      .order("id")
  );
  const spent = rows.reduce((sum, r) => sum + Number(r.cost_usd), 0);
  if (spent >= options.monthlyBudgetUsd) {
    throw new FinalError(
      `This month's limit is reached: US$${spent.toFixed(2)} of US$${options.monthlyBudgetUsd}. Raise it in Settings → Automation, or wait for next month.`,
    );
  }
}

export const siteAddress = (settings: Array<{ key: string; value: string | null }>): string =>
  (siteUrlSetting(settings) ?? "https://saigonexpress.com.au").trim().replace(/\/+$/, "");

/** The posts, products, keywords, trends and pages a blog post is planned with. */
export async function loadContext({ service, fetch }: Deps): Promise<BlogContext> {
  const [posts, settings, products, keywords, trends] = await Promise.all([
    selectAll<BlogPostRow>(() =>
      service.from("blog_posts").select(BLOG_POST_COLUMNS).order("created_at", { ascending: false }).order("id")
    ),
    service.from("settings").select("key, value"),
    selectAll<BlogProductRow>(() =>
      service
        .from("products")
        .select(BLOG_PRODUCT_COLUMNS)
        .in("product_type", BLOG_PRODUCT_TYPES)
        .eq("is_available", true)
        .eq("is_published", true)
        .order("name")
        .order("id")
    ),
    loadKeywords(service),
    loadLatestTrends(service).catch((error: Error) => {
      console.warn(`[automation] ${error.message}`);
      return null;
    }),
  ]);
  if (settings.error) throw new Error(`The settings could not be read: ${settings.error.message}`);
  const siteUrl = siteAddress(settings.data ?? []);
  let sitemapPaths: string[] = [];
  try {
    sitemapPaths = await fetchSitemapPaths(siteUrl, fetch);
  } catch (error) {
    console.warn(`[automation] Sitemap not read (${(error as Error).message}): links are checked against the database only.`);
  }
  return buildBlogContext({ posts, products, keywords, siteUrl, sitemapPaths, trends });
}
