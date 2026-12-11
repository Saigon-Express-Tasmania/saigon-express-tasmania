/**
 * marketing-trends: collects what people are searching for now, for the Facebook posts scope.
 *
 * Runs the free trend sources (_shared/trends/free-sources.ts, a port of the free part of
 * scripts/lib/trend-sources.mjs) and saves one public.fb_trend_snapshots row with origin 'edge'.
 * The suggestion seeds come from fb_config.trend_keywords, which the keyword tool refreshes.
 * The local keyword tool (npm run seo:keywords -- trends) uploads fuller runs, with Google Ads and
 * Search Console, as origin 'keyword-tool'.
 *
 * POST { action: "collect" } → { id, generated_at, sources, count }
 */
import { requireAdmin } from "../_shared/auth.ts";
import { handleCors, jsonResponse } from "../_shared/cors.ts";
import { createServiceClient } from "../_shared/supabase.ts";
import { collectFreeTrends, parseSeeds } from "../_shared/trends/free-sources.ts";

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  try {
    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return jsonResponse({ error: "Invalid JSON body" }, 400);
    }
    if (body?.action !== "collect") return jsonResponse({ error: "Unknown action" }, 400);

    const service = createServiceClient();
    const { data: config, error: configError } = await service
      .from("fb_config")
      .select("value")
      .eq("key", "trend_keywords")
      .maybeSingle();
    if (configError) throw new Error(`Failed to read the trend keywords: ${configError.message}`);

    const snapshot = await collectFreeTrends({ seeds: parseSeeds(config?.value as string | undefined) });
    if (!snapshot.items.length) {
      const reasons = Object.entries(snapshot.sources).map(([name, result]) => `${name}: ${result.message}`).join("; ");
      return jsonResponse({ error: `No source returned anything, so nothing was saved. ${reasons}`, sources: snapshot.sources }, 502);
    }
    const { data: saved, error } = await service
      .from("fb_trend_snapshots")
      .insert({ ...snapshot, origin: "edge", created_by: auth.userId })
      .select("id, generated_at")
      .single();
    if (error) throw new Error(`Failed to save the trends: ${error.message}`);
    return jsonResponse({ id: saved.id, generated_at: saved.generated_at, sources: snapshot.sources, count: snapshot.items.length });
  } catch (err) {
    console.error(`[marketing-trends] Error (admin ${auth.userId}):`, err);
    return jsonResponse({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});
