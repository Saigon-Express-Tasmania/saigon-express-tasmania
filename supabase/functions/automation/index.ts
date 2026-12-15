/**
 * automation: the weekly keyword pull and the weekly batch of blog posts.
 *
 * Called every minute by public.automation_tick() (pg_cron + pg_net) while a run is waiting. It claims
 * one run from public.automation_runs, answers at once and does one step of it in the background
 * (_shared/automation/steps.ts says which). Schedules and options: public.automation_schedules,
 * edited on the admin's Settings page.
 *
 * Only the cron job may call it: it sends the secret that the automation migration made in Vault.
 *
 * Keys: Anthropic and the photo libraries from public.ai_settings (the admin's Settings page), else
 * from the function secrets. `npm run automation:secrets` sets R2_* (to copy photos to the CDN), the
 * photo library keys and CACHE_REVALIDATE_SECRET (to clear the website's cache when a post goes live).
 *
 * POST { action: "tick" } with x-automation-secret → 202 { run, kind, step } or 200 { idle: true }
 */
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { AwsClient } from "npm:aws4fetch@1.0.20";
import { imageSize } from "npm:image-size@2.0.2";
import { addConversationTotals, logInteraction } from "../_shared/ai/log.ts";
import { loadAiSettings, providerKey, seoSetup } from "../_shared/ai/settings.ts";
import type { Deps, Run } from "../_shared/automation/runs.ts";
import { runStep } from "../_shared/automation/steps.ts";
import type { WriterCall } from "../_shared/blog/writer.ts";
import { jsonResponse } from "../_shared/cors.ts";
import { createServiceClient } from "../_shared/supabase.ts";

declare const EdgeRuntime: { waitUntil(promise: Promise<unknown>): void };

/** The platform ends a function after 150 seconds on the free plan: stop before that, and save. */
const STEP_MS = 138_000;

const env = (name: string) => Deno.env.get(name)?.trim() || null;

// ---------------------------------------------------------------------------
// Photos on the CDN (Cloudflare R2)
// ---------------------------------------------------------------------------

function r2Upload(): Deps["upload"] {
  const accountId = env("R2_ACCOUNT_ID");
  const accessKeyId = env("R2_ACCESS_KEY_ID");
  const secretAccessKey = env("R2_SECRET_ACCESS_KEY");
  const bucket = env("R2_BUCKET") ?? "saigon-express-tasmania";
  const publicUrl = env("R2_PUBLIC_URL")?.replace(/\/+$/, "");
  if (!accountId || !accessKeyId || !secretAccessKey || !publicUrl) return null;
  const aws = new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "auto" });
  return async (path, bytes, contentType) => {
    const signed = await aws.sign(
      new Request(`https://${accountId}.r2.cloudflarestorage.com/${bucket}/${path}`, {
        method: "PUT",
        headers: { "Content-Type": contentType, "Cache-Control": "public, max-age=31536000, immutable" },
        body: bytes as BodyInit,
      }),
    );
    const response = await fetch(signed, { signal: AbortSignal.timeout(60_000) });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`the CDN answered ${response.status}`);
    return `${publicUrl}/${path}`;
  };
}

/** Pixel size from the file's header, with a photo taken sideways turned upright. */
function readImageSize(bytes: Uint8Array): { width: number; height: number } | null {
  try {
    const { width, height, orientation } = imageSize(bytes);
    if (!width || !height) return null;
    return (orientation ?? 1) >= 5 ? { width: height, height: width } : { width, height };
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// The AI log
// ---------------------------------------------------------------------------

const RUN_TITLE: Record<Run["kind"], (run: Run) => string> = {
  seo_keywords: () => "Weekly keywords",
  blog_week: () => "Weekly blog batch",
  blog_post: (run) => `${{ seo: "Article", recipe: "Recipe", news: "News post" }[run.input?.type as string] ?? "Post"}${run.note.startsWith('"') ? `: ${run.note}` : ""}`,
  blog_live: () => "Post going live",
};

/** Images are left out of the log: they are the photo libraries' thumbnails, and large. */
const withoutImages = (messages: unknown) =>
  JSON.parse(JSON.stringify(messages, (_key, value) => (value?.type === "image" ? { type: "text", text: "[photo]" } : value)));

/** One ai_conversations row per run, with each model call under it, so a run shows on the AI log page. */
const callLog = (service: SupabaseClient) => async (run: Run, call: WriterCall, costUsd: number) => {
  run.state.conversationId ??= crypto.randomUUID();
  const { error } = await service.from("ai_conversations").upsert({
    id: run.state.conversationId,
    user_id: run.created_by,
    scope: "automation",
    title: RUN_TITLE[run.kind](run).slice(0, 200),
    model: call.model,
    updated_at: new Date().toISOString(),
  });
  if (error) throw new Error(error.message);
  const usage = call.message?.usage ?? {};
  await logInteraction(service, {
    conversation_id: run.state.conversationId,
    user_id: run.created_by,
    kind: "task",
    scope: "automation",
    provider: "anthropic",
    model: call.model,
    effort: call.effort,
    input: { task: call.step, run: run.id, messages: withoutImages(call.request.messages) },
    output: call.message?.content ?? [],
    stop_reason: call.message?.stop_reason ?? null,
    usage,
    cost_usd: costUsd,
    duration_ms: call.durationMs,
    error: call.error,
  });
  await addConversationTotals(service, run.state.conversationId, {
    inputTokens: (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
    outputTokens: usage.output_tokens ?? 0,
    costUsd,
  });
};

// ---------------------------------------------------------------------------
// The call
// ---------------------------------------------------------------------------

async function advance(service: SupabaseClient, run: Run): Promise<void> {
  const signal = AbortSignal.timeout(STEP_MS);
  const settings = await loadAiSettings(service);
  const apiKey = providerKey(settings, "anthropic")?.key;
  await runStep(
    {
      service,
      setup: seoSetup(settings),
      claude: apiKey ? new Anthropic({ apiKey, maxRetries: 1 }) : null,
      upload: r2Upload(),
      imageSize: readImageSize,
      revalidateSecret: env("CACHE_REVALIDATE_SECRET"),
      logCall: callLog(service),
      now: () => new Date(),
      signal,
      fetch,
    },
    run,
  );
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);
  const secret = req.headers.get("x-automation-secret") ?? "";
  if (secret.length < 32) return jsonResponse({ error: "Unauthorized" }, 401);

  try {
    const service = createServiceClient();
    const { data: allowed, error: secretError } = await service.rpc("automation_check_secret", { p_secret: secret });
    if (secretError) throw new Error(`The secret could not be checked: ${secretError.message}`);
    if (allowed !== true) return jsonResponse({ error: "Unauthorized" }, 401);

    const { data: claimed, error: claimError } = await service.rpc("automation_claim");
    if (claimError) throw new Error(`No run could be claimed: ${claimError.message}`);
    const run = (claimed as Run[] | null)?.[0];
    if (!run) return jsonResponse({ idle: true });

    EdgeRuntime.waitUntil(
      advance(service, run).catch((error) => console.error(`[automation] Run ${run.id}:`, error)),
    );
    return jsonResponse({ run: run.id, kind: run.kind, step: run.step }, 202);
  } catch (error) {
    console.error("[automation]", error);
    return jsonResponse({ error: "The automation could not run." }, 500);
  }
});
