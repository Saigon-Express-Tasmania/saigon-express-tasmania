/**
 * Writes the admin AI assistant's logs: public.ai_conversations and public.ai_interactions.
 * Only the service role writes these tables, so a browser cannot edit the record of what the
 * assistant was asked and answered.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";

export type InteractionRow = {
  conversation_id?: string | null;
  /** null for the automation, which no admin started. */
  user_id: string | null;
  kind: "chat" | "image" | "config" | "task";
  scope?: string | null;
  provider: "anthropic" | "gemini" | "pexels" | "unsplash" | "pixabay" | "youtube" | "pinterest" | "google" | "seo";
  model?: string;
  effort?: string | null;
  input?: unknown;
  output?: unknown;
  stop_reason?: string | null;
  usage?: unknown;
  cost_usd?: number;
  duration_ms?: number;
  error?: string | null;
};

/** Inserts one interaction and returns its id, or null when logging failed (logged to the console). */
export async function logInteraction(
  service: SupabaseClient,
  row: InteractionRow,
): Promise<number | null> {
  const { data, error } = await service
    .from("ai_interactions")
    .insert({
      conversation_id: row.conversation_id ?? null,
      user_id: row.user_id,
      kind: row.kind,
      scope: row.scope ?? null,
      provider: row.provider,
      model: row.model ?? "",
      effort: row.effort ?? null,
      input: row.input ?? [],
      output: row.output ?? [],
      stop_reason: row.stop_reason ?? null,
      usage: row.usage ?? {},
      cost_usd: row.cost_usd ?? 0,
      duration_ms: row.duration_ms ?? null,
      error: row.error ?? null,
    })
    .select("id")
    .single();
  if (error) {
    console.error("[admin-ai] Failed to log interaction:", error.message);
    return null;
  }
  return data.id as number;
}

/** Creates the conversation row on its first call; later calls only update the model. */
export async function ensureConversation(
  service: SupabaseClient,
  conversation: { id: string; userId: string; scope: string; title: string; model: string },
): Promise<void> {
  const { data, error } = await service
    .from("ai_conversations")
    .select("id")
    .eq("id", conversation.id)
    .maybeSingle();
  if (error) throw new Error(`Failed to load the conversation: ${error.message}`);

  if (!data) {
    const { error: insertError } = await service.from("ai_conversations").insert({
      id: conversation.id,
      user_id: conversation.userId,
      scope: conversation.scope,
      title: conversation.title.slice(0, 200),
      model: conversation.model,
    });
    if (insertError) throw new Error(`Failed to start the conversation: ${insertError.message}`);
    return;
  }

  await service
    .from("ai_conversations")
    .update({ model: conversation.model, updated_at: new Date().toISOString() })
    .eq("id", conversation.id);
}

/** Adds one call's tokens and cost to the conversation totals. */
export async function addConversationTotals(
  service: SupabaseClient,
  conversationId: string,
  added: { inputTokens: number; outputTokens: number; costUsd: number },
): Promise<void> {
  const { data, error } = await service
    .from("ai_conversations")
    .select("input_tokens, output_tokens, cost_usd")
    .eq("id", conversationId)
    .maybeSingle();
  if (error || !data) {
    if (error) console.error("[admin-ai] Failed to read conversation totals:", error.message);
    return;
  }
  const { error: updateError } = await service
    .from("ai_conversations")
    .update({
      input_tokens: Number(data.input_tokens ?? 0) + added.inputTokens,
      output_tokens: Number(data.output_tokens ?? 0) + added.outputTokens,
      cost_usd: Math.round((Number(data.cost_usd ?? 0) + added.costUsd) * 10_000) / 10_000,
      updated_at: new Date().toISOString(),
    })
    .eq("id", conversationId);
  if (updateError) {
    console.error("[admin-ai] Failed to update conversation totals:", updateError.message);
  }
}
