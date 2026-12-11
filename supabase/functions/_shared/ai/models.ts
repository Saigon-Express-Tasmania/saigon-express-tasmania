/**
 * Models the admin AI assistant may use, and what they cost.
 *
 * Keep CHAT_MODELS and IMAGE_MODELS in step with admin/src/lib/ai/models.ts (the dropdowns).
 * Chat prices are USD per million tokens (cache writes cost 1.25x input); image prices are USD
 * per 2K image (the same numbers as fbposter/src/fbposter/core/imagegen.py).
 */

export const CHAT_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] as const;
export type ChatModel = (typeof CHAT_MODELS)[number];

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];

/** Models that accept the server-side refusal fallback (`fallbacks: "default"`). */
export const FALLBACK_MODELS: ReadonlySet<string> = new Set(["claude-opus-5-5", "claude-sonnet-5-5"]);
export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const CHAT_PRICES: Record<ChatModel, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};

export const IMAGE_MODELS = ["gemini-3-pro-image", "gemini-nano-banana-2.1"] as const;
export type ImageModel = (typeof IMAGE_MODELS)[number];
export const DEFAULT_IMAGE_MODEL: ImageModel = "gemini-3-pro-image";

const IMAGE_PRICES: Record<ImageModel, number> = {
  "gemini-3-pro-image": 0.134,
  "gemini-nano-banana-2.1": 0.0504,
};

export function isChatModel(value: unknown): value is ChatModel {
  return typeof value === "string" && (CHAT_MODELS as readonly string[]).includes(value);
}

export function isEffort(value: unknown): value is Effort {
  return typeof value === "string" && (EFFORTS as readonly string[]).includes(value);
}

export function isImageModel(value: unknown): value is ImageModel {
  return typeof value === "string" && (IMAGE_MODELS as readonly string[]).includes(value);
}

export type TokenUsage = {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null; web_fetch_requests?: number | null } | null;
};

/** USD per web search (web_search tool). Fetching a page costs only its tokens. */
export const WEB_SEARCH_USD = 0.01;

/**
 * Estimated cost of one chat step, web searches included. Priced at the requested model: a step a
 * refusal fallback finished on another model is an estimate.
 */
export function chatCostUsd(model: ChatModel, usage: TokenUsage): number {
  const price = CHAT_PRICES[model];
  const input = usage.input_tokens ?? 0;
  const output = usage.output_tokens ?? 0;
  const cacheWrite = usage.cache_creation_input_tokens ?? 0;
  const cacheRead = usage.cache_read_input_tokens ?? 0;
  const total = input * price.input + cacheWrite * price.input * 1.25 + cacheRead * price.cacheRead +
    output * price.output;
  const searches = usage.server_tool_use?.web_search_requests ?? 0;
  return Math.round((total / 1_000_000 + searches * WEB_SEARCH_USD) * 10_000) / 10_000;
}

/** Estimated cost of a one-off task: its tokens plus any web searches (chatCostUsd counts both). */
export function taskCostUsd(model: ChatModel, usage: TokenUsage): number {
  return chatCostUsd(model, usage);
}

export function imageCostUsd(model: ImageModel): number {
  return IMAGE_PRICES[model];
}
