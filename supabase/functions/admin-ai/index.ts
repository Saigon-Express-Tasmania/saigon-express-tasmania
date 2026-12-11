/**
 * admin-ai: the admin dashboard's AI assistant.
 *
 * Holds the Anthropic and Gemini API keys (public.ai_settings, service role only), calls the
 * providers, and logs every call to public.ai_interactions. The agent loop, the tools and all
 * catalogue writes run in the admin app with the admin's own session; see admin/src/lib/ai/.
 *
 * POST { action: "config" }                                  → key status (never the keys)
 * POST { action: "save-config", anthropicKey?, geminiKey?, imageModel? }
 * POST { action: "chat", conversationId, scope, title, model, effort, system, tools, messages, newMessageCount }
 *                                                            → NDJSON stream (see _shared/ai/anthropic-chat.ts)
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
} from "../_shared/ai/settings.ts";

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

async function saveConfig(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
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

  const tools = body.tools;
  if (!Array.isArray(tools) || tools.length > 40) throw new RequestError("tools must be an array of at most 40");
  for (const tool of tools) {
    const t = tool as { name?: unknown; input_schema?: unknown };
    if (!t || typeof t.name !== "string" || !t.input_schema) throw new RequestError("Invalid tool definition");
  }

  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0) throw new RequestError("messages are required");
  const last = messages.at(-1) as { role?: unknown };
  if (last?.role !== "user") throw new RequestError("The last message must be from the user");

  const newMessageCount = Math.min(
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
    tools: tools as ChatStepRequest["tools"],
    messages: messages as ChatStepRequest["messages"],
    newMessageCount,
  };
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
