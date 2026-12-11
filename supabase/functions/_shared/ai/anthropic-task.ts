/**
 * One self-contained Claude call for the admin: an image check, describing a picture, writing the
 * playbook, or the day's web research. Unlike a chat step it has no tools of the browser's, may
 * ask for a JSON answer (output_config.format) and may use Anthropic's own web search and fetch.
 *
 * A web search that pauses (stop_reason "pause_turn") is continued by the browser, which sends
 * the messages again with the paused reply appended, so no single call runs for long. Events are
 * the same NDJSON as a chat step: ping, then final {message, costUsd, interactionId} or error.
 *
 * Prompts come from the browser, like the chat's: the caller is an admin (requireAdmin).
 */
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { describeError, withFallback } from "./anthropic-chat.ts";
import { isAllowedImageUrl } from "./hosts.ts";
import { addConversationTotals, logInteraction } from "./log.ts";
import { type ChatModel, type Effort, isChatModel, isEffort, taskCostUsd } from "./models.ts";
import { ndjsonResponse } from "./ndjson.ts";

export const TASK_PURPOSES = ["image-check", "photo-check", "describe-picture", "playbook", "research"] as const;
export type TaskPurpose = (typeof TASK_PURPOSES)[number];

const MAX_TOKENS = 32_000;
const MAX_SEARCHES = 8;
const MAX_FETCHES = 8;
const MAX_FETCH_TOKENS = 8_000;
const MAX_SCHEMA_BYTES = 20_000;

export class TaskRequestError extends Error {}

export type WebTools = {
  searches: number;
  fetchDomains: string[];
  maxFetches: number;
  location?: { city?: string; region?: string; country?: string; timezone?: string };
};

export type TaskRequest = {
  purpose: TaskPurpose;
  conversationId: string | null;
  scope: string | null;
  model: ChatModel;
  effort: Effort;
  maxTokens: number;
  system?: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  outputSchema?: Record<string, unknown>;
  webTools?: WebTools;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

/** User content: text, and pictures given by address on our CDN. The model fetches them itself. */
function checkUserContent(content: unknown): void {
  if (typeof content === "string") return;
  if (!Array.isArray(content)) throw new TaskRequestError("A user message must be text or content blocks.");
  for (const block of content) {
    if (!isRecord(block)) throw new TaskRequestError("Invalid content block.");
    if (block.type === "text") {
      if (typeof block.text !== "string") throw new TaskRequestError("A text block needs text.");
      continue;
    }
    if (block.type === "image") {
      const source = isRecord(block.source) ? block.source : {};
      if (source.type !== "url" || typeof source.url !== "string" || !isAllowedImageUrl(source.url)) {
        throw new TaskRequestError("Pictures must be given by an https address on the Saigon Express CDN.");
      }
      continue;
    }
    throw new TaskRequestError(`Content blocks of type ${String(block.type)} are not accepted here.`);
  }
}

function parseLocation(value: unknown): WebTools["location"] {
  if (!isRecord(value)) return undefined;
  const pick = (key: string) => (typeof value[key] === "string" ? String(value[key]).slice(0, 60) : undefined);
  return { city: pick("city"), region: pick("region"), country: pick("country"), timezone: pick("timezone") };
}

function parseWebTools(value: unknown): WebTools | undefined {
  if (value === undefined || value === null) return undefined;
  if (!isRecord(value)) throw new TaskRequestError("webTools must be an object.");
  const searches = Math.floor(Number(value.searches ?? 0));
  if (!(searches >= 1 && searches <= MAX_SEARCHES)) {
    throw new TaskRequestError(`webTools.searches must be 1 to ${MAX_SEARCHES}.`);
  }
  const rawDomains = Array.isArray(value.fetchDomains) ? value.fetchDomains : [];
  const fetchDomains = rawDomains
    .map((domain) => String(domain).trim().toLowerCase())
    .filter((domain) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(domain))
    .slice(0, 6);
  const maxFetches = Math.min(MAX_FETCHES, Math.max(0, Math.floor(Number(value.maxFetches ?? 0)) || 0));
  return { searches, fetchDomains, maxFetches, location: parseLocation(value.location) };
}

export function parseTaskRequest(body: Record<string, unknown>, isUuid: (value: string) => boolean): TaskRequest {
  const purpose = body.purpose;
  if (typeof purpose !== "string" || !(TASK_PURPOSES as readonly string[]).includes(purpose)) {
    throw new TaskRequestError("Unknown task purpose.");
  }
  if (!isChatModel(body.model)) throw new TaskRequestError("Unknown model");
  if (!isEffort(body.effort)) throw new TaskRequestError("Unknown effort");

  const maxTokens = Math.floor(Number(body.maxTokens ?? 16_000));
  if (!(maxTokens >= 256 && maxTokens <= MAX_TOKENS)) {
    throw new TaskRequestError(`maxTokens must be 256 to ${MAX_TOKENS}.`);
  }

  const system = body.system;
  if (system !== undefined && system !== null && (typeof system !== "string" || system.length > 60_000)) {
    throw new TaskRequestError("system must be text of at most 60,000 characters.");
  }

  const messages = body.messages;
  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 2 * 8 + 1) {
    throw new TaskRequestError("messages are required.");
  }
  messages.forEach((message, index) => {
    if (!isRecord(message)) throw new TaskRequestError("Invalid message.");
    const expected = index % 2 === 0 ? "user" : "assistant";
    if (message.role !== expected) throw new TaskRequestError("Messages must start with the user and alternate.");
    // Assistant turns are paused replies sent back to continue a web search, as the API returned them.
    if (expected === "user") checkUserContent(message.content);
  });
  if (messages.length % 2 === 0) {
    // A paused reply is sent back as the last message: the API carries on from it.
    const last = messages.at(-1) as { role?: string };
    if (last.role !== "assistant") throw new TaskRequestError("Invalid message order.");
  }

  let outputSchema: Record<string, unknown> | undefined;
  if (body.outputSchema !== undefined && body.outputSchema !== null) {
    if (!isRecord(body.outputSchema) || JSON.stringify(body.outputSchema).length > MAX_SCHEMA_BYTES) {
      throw new TaskRequestError("outputSchema must be a JSON schema object of at most 20 KB.");
    }
    outputSchema = body.outputSchema;
  }

  const webTools = parseWebTools(body.webTools);
  if (webTools && outputSchema) throw new TaskRequestError("A web search task answers in text, not JSON.");

  const conversationId = typeof body.conversationId === "string" && isUuid(body.conversationId)
    ? body.conversationId
    : null;
  const scope = typeof body.scope === "string" && /^[a-z][a-z0-9_-]{0,40}$/.test(body.scope) ? body.scope : null;

  return {
    purpose: purpose as TaskPurpose,
    conversationId,
    scope,
    model: body.model,
    effort: body.effort,
    maxTokens,
    system: typeof system === "string" && system.trim() ? system : undefined,
    messages: messages as Anthropic.Beta.BetaMessageParam[],
    outputSchema,
    webTools,
  };
}

function webToolDefinitions(webTools: WebTools): Anthropic.Beta.BetaToolUnion[] {
  const tools: Record<string, unknown>[] = [
    {
      type: "web_search_20260209",
      name: "web_search",
      max_uses: webTools.searches,
      ...(webTools.location ? { user_location: { type: "approximate", ...webTools.location } } : {}),
    },
  ];
  if (webTools.fetchDomains.length && webTools.maxFetches) {
    tools.push({
      type: "web_fetch_20260209",
      name: "web_fetch",
      max_uses: webTools.maxFetches,
      allowed_domains: webTools.fetchDomains,
      max_content_tokens: MAX_FETCH_TOKENS,
    });
  }
  return tools as unknown as Anthropic.Beta.BetaToolUnion[];
}

/** The log keeps the request without repeating long continuation turns. */
function loggedInput(request: TaskRequest) {
  return {
    purpose: request.purpose,
    system: request.system ?? null,
    // The first user message (text and picture addresses) and how many turns were sent.
    messages: request.messages.slice(0, 1),
    turns: request.messages.length,
    outputSchema: request.outputSchema ? true : undefined,
    webTools: request.webTools ?? undefined,
  };
}

export async function streamTask(options: {
  service: SupabaseClient;
  userId: string;
  apiKey: string;
  request: TaskRequest;
  signal: AbortSignal;
}): Promise<Response> {
  const { service, userId, apiKey, request, signal } = options;
  const client = new Anthropic({ apiKey, maxRetries: 2 });
  const started = Date.now();
  const controller = new AbortController();
  signal.addEventListener("abort", () => controller.abort());

  let conversationId = request.conversationId;
  if (conversationId) {
    const { data } = await service.from("ai_conversations").select("id").eq("id", conversationId).maybeSingle();
    if (!data) conversationId = null;
  }

  return ndjsonResponse(async (send) => {
    try {
      const params = withFallback({
        model: request.model,
        max_tokens: request.maxTokens,
        messages: request.messages,
        ...(request.system ? { system: request.system } : {}),
        output_config: {
          effort: request.effort,
          ...(request.outputSchema ? { format: { type: "json_schema", schema: request.outputSchema } } : {}),
        },
        ...(request.webTools
          ? {
            tools: webToolDefinitions(request.webTools),
            // Each search, and each turn after a pause, sends everything found so far again.
            cache_control: { type: "ephemeral" },
          }
          : {}),
      } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming);

      const message = await client.beta.messages.create(params, { signal: controller.signal });
      const costUsd = taskCostUsd(request.model, message.usage);
      const interactionId = await logInteraction(service, {
        conversation_id: conversationId,
        user_id: userId,
        kind: "task",
        scope: request.scope,
        provider: "anthropic",
        model: request.model,
        effort: request.effort,
        input: loggedInput(request),
        output: message.content,
        stop_reason: message.stop_reason,
        usage: message.usage,
        cost_usd: costUsd,
        duration_ms: Date.now() - started,
      });
      if (conversationId) {
        await addConversationTotals(service, conversationId, {
          inputTokens: (message.usage.input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) +
            (message.usage.cache_creation_input_tokens ?? 0),
          outputTokens: message.usage.output_tokens ?? 0,
          costUsd,
        });
      }
      send({ type: "final", message, costUsd, interactionId });
    } catch (err) {
      const { message, retryable } = describeError(err);
      if (!(err instanceof Anthropic.APIUserAbortError)) {
        console.error(`[admin-ai] Task ${request.purpose} failed (admin ${userId}):`, err);
      }
      await logInteraction(service, {
        conversation_id: conversationId,
        user_id: userId,
        kind: "task",
        scope: request.scope,
        provider: "anthropic",
        model: request.model,
        effort: request.effort,
        input: loggedInput(request),
        error: message,
        duration_ms: Date.now() - started,
      });
      send({ type: "error", message, retryable });
    }
  }, () => controller.abort());
}
