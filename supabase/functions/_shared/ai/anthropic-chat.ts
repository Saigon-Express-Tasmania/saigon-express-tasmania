/**
 * One step of the admin AI assistant's conversation: a single streamed Claude call.
 *
 * The browser runs the agent loop and the tools (with the admin's own session); this only holds
 * the API key, calls Claude, streams the reply back as NDJSON and logs the step. Events:
 *   {type: "text" | "thinking", delta}       while the reply streams
 *   {type: "tool_start", id, name}           when a tool call begins
 *   {type: "ping"}                           every 15 s, so idle connections stay open
 *   {type: "final", message, costUsd, interactionId}
 *   {type: "error", message, retryable}
 */
import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { corsHeaders } from "../cors.ts";
import { addConversationTotals, ensureConversation, logInteraction } from "./log.ts";
import { type ChatModel, chatCostUsd, type Effort, FALLBACK_BETA, FALLBACK_MODELS } from "./models.ts";

const MAX_TOKENS = 32_000;
const PING_MS = 15_000;

export type ChatStepRequest = {
  conversationId: string;
  scope: string;
  title: string;
  model: ChatModel;
  effort: Effort;
  system: Anthropic.Beta.BetaTextBlockParam[];
  tools: Anthropic.Beta.BetaTool[];
  messages: Anthropic.Beta.BetaMessageParam[];
  newMessageCount: number;
};

function describeError(err: unknown): { message: string; retryable: boolean } {
  if (err instanceof Anthropic.APIUserAbortError) {
    return { message: "Stopped.", retryable: false };
  }
  if (err instanceof Anthropic.AuthenticationError) {
    return { message: "Anthropic rejected the API key. Check it in Settings → AI assistant.", retryable: false };
  }
  if (err instanceof Anthropic.PermissionDeniedError) {
    return { message: `Anthropic refused this request: ${err.message}`, retryable: false };
  }
  if (err instanceof Anthropic.RateLimitError) {
    return { message: "Anthropic's rate limit was reached. Wait a minute and try again.", retryable: false };
  }
  if (err instanceof Anthropic.BadRequestError) {
    return { message: `Anthropic could not process the request: ${err.message}`, retryable: false };
  }
  if (err instanceof Anthropic.APIConnectionError) {
    return { message: "The connection to Anthropic dropped.", retryable: true };
  }
  if (err instanceof Anthropic.APIError) {
    return { message: `Anthropic error ${err.status ?? ""}: ${err.message}`.trim(), retryable: false };
  }
  // Anything else (e.g. a tool input the SDK could not parse) is worth re-running once.
  return { message: err instanceof Error ? err.message : "Unknown error", retryable: true };
}

export async function streamChatStep(options: {
  service: SupabaseClient;
  userId: string;
  apiKey: string;
  request: ChatStepRequest;
  signal: AbortSignal;
}): Promise<Response> {
  const { service, userId, apiKey, request, signal } = options;

  const isNewConversation = request.messages.length <= request.newMessageCount;
  await ensureConversation(service, {
    id: request.conversationId,
    userId,
    scope: request.scope,
    title: request.title,
    model: request.model,
  });

  const client = new Anthropic({ apiKey, maxRetries: 2 });
  const encoder = new TextEncoder();
  const started = Date.now();
  let stream: ReturnType<typeof client.beta.messages.stream> | null = null;

  const loggedInput = {
    messages: request.messages.slice(-Math.max(1, request.newMessageCount)),
    // The system prompt and tool list are stored once, with the conversation's first step.
    ...(isNewConversation
      ? { system: request.system, tools: request.tools.map((tool) => tool.name) }
      : {}),
  };

  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send = (event: unknown) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      const ping = setInterval(() => send({ type: "ping" }), PING_MS);

      try {
        const params: Parameters<typeof client.beta.messages.stream>[0] = {
          model: request.model,
          max_tokens: MAX_TOKENS,
          system: request.system,
          tools: request.tools,
          messages: request.messages,
          thinking: { type: "adaptive", display: "summarized" },
          output_config: { effort: request.effort },
          cache_control: { type: "ephemeral" },
        };
        if (FALLBACK_MODELS.has(request.model)) {
          params.betas = [FALLBACK_BETA];
          params.fallbacks = "default";
        }

        stream = client.beta.messages.stream(params, { signal });
        for await (const event of stream) {
          if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
            send({ type: "tool_start", id: event.content_block.id, name: event.content_block.name });
          } else if (event.type === "content_block_delta") {
            if (event.delta.type === "text_delta") send({ type: "text", delta: event.delta.text });
            else if (event.delta.type === "thinking_delta") send({ type: "thinking", delta: event.delta.thinking });
          }
        }
        const message = await stream.finalMessage();
        const costUsd = chatCostUsd(request.model, message.usage);

        const interactionId = await logInteraction(service, {
          conversation_id: request.conversationId,
          user_id: userId,
          kind: "chat",
          scope: request.scope,
          provider: "anthropic",
          model: request.model,
          effort: request.effort,
          input: loggedInput,
          output: message.content,
          stop_reason: message.stop_reason,
          usage: message.usage,
          cost_usd: costUsd,
          duration_ms: Date.now() - started,
        });
        await addConversationTotals(service, request.conversationId, {
          inputTokens: (message.usage.input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) +
            (message.usage.cache_creation_input_tokens ?? 0),
          outputTokens: message.usage.output_tokens ?? 0,
          costUsd,
        });

        send({ type: "final", message, costUsd, interactionId });
      } catch (err) {
        const { message, retryable } = describeError(err);
        if (!(err instanceof Anthropic.APIUserAbortError)) {
          console.error(`[admin-ai] Chat step failed (admin ${userId}):`, err);
        }
        await logInteraction(service, {
          conversation_id: request.conversationId,
          user_id: userId,
          kind: "chat",
          scope: request.scope,
          provider: "anthropic",
          model: request.model,
          effort: request.effort,
          input: loggedInput,
          output: [],
          error: message,
          duration_ms: Date.now() - started,
        });
        send({ type: "error", message, retryable });
      } finally {
        clearInterval(ping);
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      }
    },
    cancel() {
      stream?.abort();
    },
  });

  return new Response(body, {
    headers: {
      ...corsHeaders,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
