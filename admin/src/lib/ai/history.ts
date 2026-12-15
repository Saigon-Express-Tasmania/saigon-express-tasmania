/**
 * Reading logged AI conversations back: the list for the AI log page, and a whole conversation
 * (messages, chat items and proposals) to show it or reopen it in the assistant.
 */
import supabase from '@/lib/supabase/client';
import { changeRowFromLog, type ChangeLogRow } from './changes';
import { itemsFromMessages, type ChatItem } from './chat-items';
import { findScope } from './scopes';
import type { AiMessage, AiSystemBlock, ChangeSet } from './types';

export type ConversationRow = {
  id: string;
  user_id: string | null;
  scope: string;
  title: string | null;
  model: string | null;
  input_tokens: number;
  output_tokens: number;
  cost_usd: number;
  created_at: string;
  updated_at: string;
  user_label?: string;
};

export type InteractionRow = {
  id: number;
  kind: 'chat' | 'image' | 'task' | 'config';
  provider: string;
  model: string | null;
  effort: string | null;
  input: Record<string, unknown> | null;
  output: unknown;
  stop_reason: string | null;
  usage: Record<string, number> | null;
  cost_usd: number;
  duration_ms: number | null;
  error: string | null;
  created_at: string;
};

async function userLabels(ids: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (unique.length === 0) return new Map();
  const { data } = await supabase.from('user_profiles').select('id, email, display_name').in('id', unique);
  return new Map(
    ((data ?? []) as Array<{ id: string; email: string | null; display_name: string | null }>).map((row) => [
      row.id,
      row.display_name || row.email || row.id.slice(0, 8),
    ]),
  );
}

export async function listConversations(page: { limit: number; offset: number; search?: string }): Promise<{
  rows: ConversationRow[];
  total: number;
}> {
  let query = supabase
    .from('ai_conversations')
    .select('id, user_id, scope, title, model, input_tokens, output_tokens, cost_usd, created_at, updated_at', {
      count: 'exact',
    })
    .order('updated_at', { ascending: false })
    .range(page.offset, page.offset + page.limit - 1);
  const search = page.search?.replace(/[,()*%\\:"]/g, ' ').trim();
  if (search) query = query.ilike('title', `%${search}%`);
  const { data, error, count } = await query;
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as ConversationRow[]).map((row) => ({ ...row, cost_usd: Number(row.cost_usd ?? 0) }));
  const labels = await userLabels(rows.map((row) => row.user_id ?? ''));
  return {
    rows: rows.map((row) => ({ ...row, user_label: row.user_id ? labels.get(row.user_id) : undefined })),
    total: count ?? rows.length,
  };
}

/** Proposals from the change log, numbered P1, P2, … in the order they were made. */
export function changeSetsFromLog(rows: ChangeLogRow[]): ChangeSet[] {
  const sets = new Map<string, ChangeSet>();
  for (const row of [...rows].sort((a, b) => a.id - b.id)) {
    let set = sets.get(row.proposal_id);
    if (!set) {
      set = {
        proposalId: row.proposal_id,
        number: sets.size + 1,
        tool: row.tool,
        summary: row.summary ?? '',
        rows: [],
        interactionId: row.interaction_id,
        createdAt: row.created_at,
      };
      sets.set(row.proposal_id, set);
    }
    set.rows.push(changeRowFromLog(row));
  }
  return [...sets.values()];
}

export async function loadChangeLog(conversationId: string): Promise<ChangeLogRow[]> {
  const { data, error } = await supabase
    .from('ai_changes')
    .select(
      'id, conversation_id, interaction_id, proposal_id, tool, summary, table_name, record_id, label, before, after, status, error, created_at',
    )
    .eq('conversation_id', conversationId)
    .order('id');
  if (error) throw new Error(error.message);
  return (data ?? []) as ChangeLogRow[];
}

export type ConversationHistory = {
  conversation: ConversationRow;
  /** The API messages, rebuilt from the successful steps. */
  messages: AiMessage[];
  system: AiSystemBlock[] | null;
  items: ChatItem[];
  proposals: ChangeSet[];
  interactions: InteractionRow[];
};

export async function loadConversationHistory(conversationId: string): Promise<ConversationHistory> {
  const [conversationResult, interactionResult, changeLog] = await Promise.all([
    supabase
      .from('ai_conversations')
      .select('id, user_id, scope, title, model, input_tokens, output_tokens, cost_usd, created_at, updated_at')
      .eq('id', conversationId)
      .maybeSingle(),
    supabase
      .from('ai_interactions')
      .select('id, kind, provider, model, effort, input, output, stop_reason, usage, cost_usd, duration_ms, error, created_at')
      .eq('conversation_id', conversationId)
      .order('id'),
    loadChangeLog(conversationId),
  ]);
  if (conversationResult.error) throw new Error(conversationResult.error.message);
  if (interactionResult.error) throw new Error(interactionResult.error.message);
  if (!conversationResult.data) throw new Error('This conversation is not in the log.');

  const conversation = conversationResult.data as ConversationRow;
  conversation.cost_usd = Number(conversation.cost_usd ?? 0);
  const labels = await userLabels([conversation.user_id ?? '']);
  conversation.user_label = conversation.user_id ? labels.get(conversation.user_id) : undefined;

  const interactions = ((interactionResult.data ?? []) as InteractionRow[]).map((row) => ({
    ...row,
    cost_usd: Number(row.cost_usd ?? 0),
  }));

  // Each successful chat step logged the messages added since the previous one, then its reply.
  const messages: AiMessage[] = [];
  let system: AiSystemBlock[] | null = null;
  for (const step of interactions) {
    if (step.kind !== 'chat' || step.error) continue;
    const input = step.input ?? {};
    if (!system && Array.isArray(input.system)) system = input.system as AiSystemBlock[];
    messages.push(...((input.messages as AiMessage[] | undefined) ?? []));
    messages.push({ role: 'assistant', content: step.output ?? [] } as unknown as AiMessage);
  }

  const proposals = changeSetsFromLog(changeLog);
  const byNumber = new Map(proposals.map((set) => [set.number, set.proposalId]));
  const scope = findScope(conversation.scope);
  const items = itemsFromMessages(messages, (name) => scope?.describeToolCall(name) ?? name, byNumber);

  return { conversation, messages, system, items, proposals, interactions };
}
