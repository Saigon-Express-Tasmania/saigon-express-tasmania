/**
 * admin-ai: the admin dashboard's AI assistant.
 *
 * Holds the Anthropic and Gemini API keys (public.ai_settings, service role only), calls the
 * providers, and logs every call to public.ai_interactions. The agent loop, the tools and all
 * catalogue writes run in the admin app with the admin's own session; see admin/src/lib/ai/.
 *
 * POST { action: "config" }                                  → key status (never the keys), Blog & SEO options
 * POST { action: "save-config", anthropicKey?, geminiKey?, imageModel?, seoKeys?: {name: key | null}, seoConfig? }
 * POST { action: "chat", conversationId, scope, title, model, effort, system, tools, messages, newMessageCount,
 *        continuation?, container? }                       → NDJSON stream (see _shared/ai/anthropic-chat.ts)
 *        tools may include the web_search_20260318 / web_fetch_20260318 server tools; continuation resends
 *        a turn that stopped with pause_turn (the last message is then the assistant's).
 * POST { action: "image", conversationId?, scope?, prompt, references: [{url, role, label?}], aspectRatio }
 * POST { action: "task", purpose, conversationId?, scope?, model, effort, maxTokens, system?, messages,
 *        outputSchema?, webTools? }                         → NDJSON stream (see _shared/ai/anthropic-task.ts)
 */
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { requireAdmin } from "../_shared/auth.ts";
import { handleCors, jsonResponse } from "../_shared/cors.ts";
import { createServiceClient } from "../_shared/supabase.ts";
import { type ChatStepRequest, streamChatStep } from "../_shared/ai/anthropic-chat.ts";
import { parseTaskRequest, streamTask, TaskRequestError } from "../_shared/ai/anthropic-task.ts";
import { isAllowedImageHost } from "../_shared/ai/hosts.ts";
import {
  checkGeminiModel,
  drawImage,
  ImageError,
  type ImageReference,
  isAspectRatio,
  toBase64,
} from "../_shared/ai/gemini-image.ts";
import { logInteraction } from "../_shared/ai/log.ts";
import { imageCostUsd, isChatModel, isEffort, isImageModel } from "../_shared/ai/models.ts";
import {
  type AiProvider,
  type AiSettings,
  IMAGE_MODEL_SETTING,
  imageModel,
  KEY_SETTING,
  loadAiSettings,
  providerStatus,
  requireProviderKey,
  seoKeyStatus,
  seoSetup,
} from "../_shared/ai/settings.ts";
import { parseSeoConfig, SEO_CONFIG_SETTING, SEO_KEY_NAMES, SEO_KEYS, type SeoKeyName } from "../_shared/seo/config.ts";
import { accessToken, parseServiceAccount, SEARCH_CONSOLE_SCOPE } from "../_shared/seo/google-auth.ts";
import { testPhotoKey } from "../_shared/seo/stock-photos.ts";
import { testPinterestToken, testYoutubeKey } from "../_shared/seo/trend-sources.ts";

const MAX_BODY_BYTES = 12 * 1024 * 1024;
const MAX_REFERENCE_BYTES = 10 * 1024 * 1024;
const MAX_REFERENCES = 5;
const MAX_LABEL_LENGTH = 300;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class RequestError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new RequestError("Invalid request body");
  }
  return value as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// config / save-config
// ---------------------------------------------------------------------------

async function getConfig(service: SupabaseClient, settings?: AiSettings) {
  const loaded = settings ?? (await loadAiSettings(service));
  return {
    anthropic: providerStatus(loaded, "anthropic"),
    gemini: providerStatus(loaded, "gemini"),
    imageModel: imageModel(loaded),
    seo: {
      keys: seoKeyStatus(loaded),
      config: seoSetup(loaded).config,
      configSaved: loaded.has(SEO_CONFIG_SETTING),
    },
  };
}

async function testAnthropicKey(key: string): Promise<void> {
  try {
    await new Anthropic({ apiKey: key, maxRetries: 1 }).models.retrieve("claude-haiku-5-5");
  } catch (err) {
    if (err instanceof Anthropic.AuthenticationError || err instanceof Anthropic.PermissionDeniedError) {
      throw new RequestError("Anthropic rejected this API key.");
    }
    if (err instanceof Anthropic.APIError) {
      throw new RequestError(`Could not check the Anthropic key: ${err.message}`, 502);
    }
    throw err;
  }
}

async function testGeminiKey(key: string, model: Parameters<typeof checkGeminiModel>[1]): Promise<void> {
  try {
    await checkGeminiModel(key, model);
  } catch (err) {
    if (err instanceof ImageError) throw new RequestError(err.message, err.status);
    throw err;
  }
}

function parseKey(value: unknown, provider: string): string | null {
  if (value === null || value === "") return null;
  if (typeof value !== "string") throw new RequestError(`${provider} key must be a string`);
  const key = value.trim();
  if (key.length < 20 || key.length > 400 || /\s/.test(key)) {
    throw new RequestError(`That doesn't look like a ${provider} API key.`);
  }
  return key;
}

const SEO_KEY_PROVIDER: Record<SeoKeyName, "pexels" | "unsplash" | "pixabay" | "youtube" | "pinterest" | "google"> = {
  pexels: "pexels",
  unsplash: "unsplash",
  pixabay: "pixabay",
  youtube: "youtube",
  pinterest: "pinterest",
  google: "google",
  googleAdsToken: "google",
};

/** Checks a Blog & SEO key and returns the text to store. Errors never quote the key. */
async function checkSeoKey(name: SeoKeyName, value: string): Promise<string> {
  const label = SEO_KEYS[name].label;
  if (name === "google") {
    if (value.length > 10_000) throw new RequestError("That Google key is too long.");
    let account;
    try {
      account = parseServiceAccount(value);
    } catch (err) {
      throw new RequestError(err instanceof Error ? err.message : "The Google key is not readable.");
    }
    try {
      await accessToken(account, SEARCH_CONSOLE_SCOPE);
    } catch (err) {
      throw new RequestError(`Google did not accept this service account key: ${err instanceof Error ? err.message : err}`);
    }
    return JSON.stringify(account);
  }
  if (name === "googleAdsToken") {
    if (!/^[A-Za-z0-9_-]{10,64}$/.test(value)) throw new RequestError("That doesn't look like a Google Ads developer token.");
    return value;
  }
  const key = parseKey(value, label.replace(/ (API key|access key|access token)$/i, ""));
  if (!key) return "";
  try {
    if (name === "pexels" || name === "unsplash" || name === "pixabay") await testPhotoKey(name, key);
    else if (name === "youtube") await testYoutubeKey(key);
    else if (name === "pinterest") await testPinterestToken(key);
  } catch (err) {
    const reason = err instanceof Error ? err.message.replace(key, "…") : "no details";
    throw new RequestError(`The ${label} did not work: ${reason}`);
  }
  return key;
}

async function saveSeoSettings(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const now = new Date().toISOString();
  if ("seoKeys" in body) {
    const keys = asRecord(body.seoKeys);
    const changes: Array<{ name: SeoKeyName; value: string | null }> = [];
    for (const [name, raw] of Object.entries(keys)) {
      if (!(SEO_KEY_NAMES as string[]).includes(name)) throw new RequestError(`Unknown key: ${name}`);
      if (raw !== null && typeof raw !== "string") throw new RequestError(`${name} must be a string or null`);
      const value = raw === null ? null : raw.trim() || null;
      changes.push({ name: name as SeoKeyName, value: value ? await checkSeoKey(name as SeoKeyName, value) : null });
    }
    for (const change of changes) {
      const setting = SEO_KEYS[change.name].setting;
      const { error } = change.value
        ? await service.from("ai_settings").upsert(
          { key: setting, value: change.value, updated_at: now, updated_by: userId },
          { onConflict: "key" },
        )
        : await service.from("ai_settings").delete().eq("key", setting);
      if (error) throw new Error(`Failed to save the ${SEO_KEYS[change.name].label}: ${error.message}`);
      await logInteraction(service, {
        user_id: userId,
        kind: "config",
        provider: SEO_KEY_PROVIDER[change.name],
        input: { action: change.value ? "set-key" : "clear-key", key: change.name },
      });
    }
  }
  if ("seoConfig" in body) {
    const config = parseSeoConfig(body.seoConfig);
    const { error } = await service.from("ai_settings").upsert(
      { key: SEO_CONFIG_SETTING, value: JSON.stringify(config), updated_at: now, updated_by: userId },
      { onConflict: "key" },
    );
    if (error) throw new Error(`Failed to save the Blog & SEO options: ${error.message}`);
    await logInteraction(service, {
      user_id: userId,
      kind: "config",
      provider: "seo",
      input: { action: "set-seo-config", config },
    });
  }
}

async function saveConfig(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  await saveSeoSettings(service, userId, body);
  const settings = await loadAiSettings(service);
  let nextImageModel = imageModel(settings);

  if ("imageModel" in body) {
    if (!isImageModel(body.imageModel)) throw new RequestError("Unknown image model");
    nextImageModel = body.imageModel;
  }

  const changes: Array<{ provider: AiProvider; key: string | null }> = [];
  if ("anthropicKey" in body) {
    const key = parseKey(body.anthropicKey, "Anthropic");
    if (key) await testAnthropicKey(key);
    changes.push({ provider: "anthropic", key });
  }
  if ("geminiKey" in body) {
    const key = parseKey(body.geminiKey, "Gemini");
    if (key) await testGeminiKey(key, nextImageModel);
    changes.push({ provider: "gemini", key });
  }

  const now = new Date().toISOString();
  for (const change of changes) {
    const settingKey = KEY_SETTING[change.provider];
    const { error } = change.key
      ? await service.from("ai_settings").upsert(
        { key: settingKey, value: change.key, updated_at: now, updated_by: userId },
        { onConflict: "key" },
      )
      : await service.from("ai_settings").delete().eq("key", settingKey);
    if (error) throw new Error(`Failed to save the ${change.provider} key: ${error.message}`);

    await logInteraction(service, {
      user_id: userId,
      kind: "config",
      provider: change.provider,
      input: { action: change.key ? "set-key" : "clear-key" },
    });
  }

  if ("imageModel" in body) {
    const { error } = await service.from("ai_settings").upsert(
      { key: IMAGE_MODEL_SETTING, value: nextImageModel, updated_at: now, updated_by: userId },
      { onConflict: "key" },
    );
    if (error) throw new Error(`Failed to save the image model: ${error.message}`);
    await logInteraction(service, {
      user_id: userId,
      kind: "config",
      provider: "gemini",
      model: nextImageModel,
      input: { action: "set-image-model" },
    });
  }

  return getConfig(service);
}

// ---------------------------------------------------------------------------
// chat
// ---------------------------------------------------------------------------

function parseChatRequest(body: Record<string, unknown>): ChatStepRequest {
  const conversationId = String(body.conversationId ?? "");
  if (!UUID_RE.test(conversationId)) throw new RequestError("conversationId must be a UUID");

  const scope = String(body.scope ?? "").trim();
  if (!/^[a-z][a-z0-9_-]{0,40}$/.test(scope)) throw new RequestError("scope is required");

  if (!isChatModel(body.model)) throw new RequestError("Unknown model");
  if (!isEffort(body.effort)) throw new RequestError("Unknown effort");

  const system = body.system;
  if (!Array.isArray(system) || system.length === 0 || system.length > 6) {
    throw new RequestError("system must be 1-6 text blocks");
  }
  for (const block of system) {
    if (!block || typeof block !== "object" || (block as { type?: unknown }).type !== "text") {
      throw new RequestError("system blocks must be text blocks");
    }
  }

  const rawTools = body.tools;
  if (!Array.isArray(rawTools) || rawTools.length > 40) throw new RequestError("tools must be an array of at most 40");
  const tools = rawTools.map(parseTool);

  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) throw new RequestError("messages are required");
  const last = messages.at(-1) as { role?: unknown };
  const continuing = body.continuation === true && last?.role === "assistant";
  if (last?.role !== "user" && !continuing) throw new RequestError("The last message must be from the user");

  const container = typeof body.container === "string" && /^[\w-]{1,128}$/.test(body.container)
    ? body.container
    : undefined;

  // A continuation adds no message: the paused reply it resends was logged with the step before.
  const newMessageCount = continuing ? 0 : Math.min(
    Math.max(1, Math.floor(Number(body.newMessageCount ?? 1)) || 1),
    messages.length,
  );

  return {
    conversationId,
    scope,
    title: String(body.title ?? "").trim(),
    model: body.model,
    effort: body.effort,
    system: system as ChatStepRequest["system"],
    tools,
    messages: messages as ChatStepRequest["messages"],
    newMessageCount,
    container,
  };
}

// Web searches are weighted to Hobart, where our readers are.
const HOBART = {
  type: "approximate",
  city: "Hobart",
  region: "Tasmania",
  country: "AU",
  timezone: "Australia/Hobart",
} as const;

function clampUses(value: unknown, fallback = 5): number {
  const uses = Math.round(Number(value));
  return Number.isFinite(uses) && uses >= 1 ? Math.min(uses, 10) : fallback;
}

/**
 * A client tool passes through (the browser runs it). Of the server tools only web search and web
 * fetch are allowed, rebuilt here so a request can't switch on anything else.
 */
function parseTool(tool: unknown): ChatStepRequest["tools"][number] {
  const t = asRecord(tool);
  if (t.type === "web_search_20260318") {
    return { type: "web_search_20260318", name: "web_search", max_uses: clampUses(t.max_uses), user_location: HOBART };
  }
  if (t.type === "web_fetch_20260318") {
    const maxTokens = Math.round(Number(t.max_content_tokens));
    return {
      type: "web_fetch_20260318",
      name: "web_fetch",
      max_uses: clampUses(t.max_uses),
      max_content_tokens: Number.isFinite(maxTokens) && maxTokens >= 1000 ? Math.min(maxTokens, 50_000) : 25_000,
      citations: { enabled: true },
    };
  }
  if (t.type !== undefined && t.type !== "custom") throw new RequestError(`Tool type not allowed: ${String(t.type)}`);
  if (typeof t.name !== "string" || !t.input_schema) throw new RequestError("Invalid tool definition");
  return t as unknown as ChatStepRequest["tools"][number];
}

// ---------------------------------------------------------------------------
// image
// ---------------------------------------------------------------------------

const REFERENCE_LABELS = {
  current:
    "Photo of this menu item as it is now. Keep the same food: the same ingredients, portion and serving dish, unless the brief says otherwise.",
  style:
    "Style reference only: match its lighting, background, camera angle and plating style. Do not copy its food.",
} as const;

async function fetchReference(url: string): Promise<{ mimeType: string; data: string }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new RequestError(`Invalid reference image URL: ${url}`);
  }
  if (parsed.protocol !== "https:" || !isAllowedImageHost(parsed.hostname)) {
    throw new RequestError(`Reference images must come from the Saigon Express CDN: ${url}`);
  }

  let response: Response;
  try {
    response = await fetch(parsed, { signal: AbortSignal.timeout(20_000), redirect: "error" });
  } catch {
    throw new RequestError(`Could not download the reference image ${url}`, 502);
  }
  if (!response.ok) throw new RequestError(`Reference image ${url} returned HTTP ${response.status}`, 502);

  const mimeType = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (!["image/jpeg", "image/png", "image/webp"].includes(mimeType)) {
    throw new RequestError(`Reference ${url} is not a JPEG, PNG or WebP image`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > MAX_REFERENCE_BYTES) throw new RequestError(`Reference ${url} is too large`);
  return { mimeType, data: toBase64(bytes) };
}

async function conversationExists(service: SupabaseClient, id: string): Promise<boolean> {
  const { data } = await service.from("ai_conversations").select("id").eq("id", id).maybeSingle();
  return Boolean(data);
}

async function generateImage(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const prompt = String(body.prompt ?? "").trim();
  if (prompt.length < 10 || prompt.length > 4000) throw new RequestError("prompt must be 10-4000 characters");

  const aspectRatio = body.aspectRatio ?? "1:1";
  if (!isAspectRatio(aspectRatio)) throw new RequestError("Unknown aspect ratio");

  const rawReferences = body.references ?? [];
  if (!Array.isArray(rawReferences) || rawReferences.length > MAX_REFERENCES) {
    throw new RequestError(`references must be an array of at most ${MAX_REFERENCES}`);
  }
  const referenceSpecs = rawReferences.map((item) => {
    const ref = asRecord(item);
    const role = ref.role === "current" ? "current" : "style";
    // A caller may say what the picture is for in its own words (the Facebook scope labels dish
    // and style pictures); otherwise the menu wording for its role is used.
    const label = typeof ref.label === "string" ? ref.label.trim().slice(0, MAX_LABEL_LENGTH) : "";
    return { url: String(ref.url ?? ""), role, label } as const;
  });

  const conversationId = typeof body.conversationId === "string" && UUID_RE.test(body.conversationId) &&
      (await conversationExists(service, body.conversationId))
    ? body.conversationId
    : null;
  const scope = typeof body.scope === "string" ? body.scope.slice(0, 40) : null;

  const settings = await loadAiSettings(service);
  const apiKey = requireProviderKey(settings, "gemini");
  const model = imageModel(settings);
  const started = Date.now();

  const references: ImageReference[] = [];
  for (const spec of referenceSpecs) {
    const fetched = await fetchReference(spec.url);
    references.push({ label: spec.label || REFERENCE_LABELS[spec.role], ...fetched });
  }

  const loggedOutput = { prompt, aspectRatio, references: referenceSpecs };
  try {
    const drawn = await drawImage({ apiKey, model, prompt, references, aspectRatio });
    const costUsd = imageCostUsd(model);
    const interactionId = await logInteraction(service, {
      conversation_id: conversationId,
      user_id: userId,
      kind: "image",
      scope,
      provider: "gemini",
      model,
      input: loggedOutput,
      output: { text: drawn.text, mimeType: drawn.mimeType },
      usage: { images: 1 },
      cost_usd: costUsd,
      duration_ms: Date.now() - started,
    });
    return {
      imageBase64: drawn.data,
      mimeType: drawn.mimeType,
      text: drawn.text,
      model,
      costUsd,
      interactionId,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    await logInteraction(service, {
      conversation_id: conversationId,
      user_id: userId,
      kind: "image",
      scope,
      provider: "gemini",
      model,
      input: loggedOutput,
      error: message,
      duration_ms: Date.now() - started,
    });
    if (err instanceof ImageError) throw new RequestError(err.message, err.status);
    throw err;
  }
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
    if (length > MAX_BODY_BYTES) throw new RequestError("Request too large. Start a new chat.", 413);

    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new RequestError("Invalid JSON body");
    }
    const body = asRecord(raw);
    const service = createServiceClient();

    switch (body.action) {
      case "config":
        return jsonResponse(await getConfig(service));
      case "save-config":
        return jsonResponse(await saveConfig(service, auth.userId, body));
      case "chat": {
        const request = parseChatRequest(body);
        const settings = await loadAiSettings(service);
        const apiKey = requireProviderKey(settings, "anthropic");
        return await streamChatStep({ service, userId: auth.userId, apiKey, request, signal: req.signal });
      }
      case "image":
        return jsonResponse(await generateImage(service, auth.userId, body));
      case "task": {
        let request;
        try {
          request = parseTaskRequest(body, (value) => UUID_RE.test(value));
        } catch (err) {
          if (err instanceof TaskRequestError) throw new RequestError(err.message);
          throw err;
        }
        const settings = await loadAiSettings(service);
        const apiKey = requireProviderKey(settings, "anthropic");
        return await streamTask({ service, userId: auth.userId, apiKey, request, signal: req.signal });
      }
      default:
        throw new RequestError("Unknown action");
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    const status = err instanceof RequestError
      ? err.status
      : message.startsWith("No ") && message.includes("API key")
      ? 400
      : 500;
    if (status >= 500) console.error(`[admin-ai] Error (admin ${auth.userId}):`, err);
    return jsonResponse({ error: message }, status);
  }
});
