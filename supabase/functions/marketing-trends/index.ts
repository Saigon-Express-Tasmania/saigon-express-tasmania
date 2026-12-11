/**
 * marketing-trends: collects what people are searching for now, for the Facebook posts scope.
 *
 * Runs the trend sources of _shared/seo/trend-sources.ts with the same setup as admin-seo (the
 * sources, keys and options saved in Settings → Blog & SEO, the P1 keywords of seo_keywords as
 * seeds) and saves one public.fb_trend_snapshots row with origin 'edge', where the Facebook posts
 * assistant and fbposter read it. The keyword tool (npm run seo:keywords -- trends) saves its runs
 * there too, as origin 'keyword-tool'.
 *
 * POST { action: "collect" } → { id, generated_at, sources, count }
 */
import { requireAdmin } from "../_shared/auth.ts";
import { handleCors, jsonResponse } from "../_shared/cors.ts";
import { loadAiSettings, seoSetup } from "../_shared/ai/settings.ts";
import { trendSeeds } from "../_shared/seo/keywords.ts";
import { collectTrends } from "../_shared/seo/trend-sources.ts";
import { createServiceClient } from "../_shared/supabase.ts";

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
    const setup = seoSetup(await loadAiSettings(service));
    const { data: rows, error: keywordError } = await service
      .from("seo_keywords")
      .select("keyword, language, priority, keyword_group, category, status")
      .order("id");
    // Without our keywords the suggestion sources have no seeds; the others still run.
    if (keywordError) console.warn(`[marketing-trends] Keywords not read: ${keywordError.message}`);

    const snapshot = await collectTrends({ setup, seeds: trendSeeds(rows ?? []) });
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
