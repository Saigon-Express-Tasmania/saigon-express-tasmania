/**
 * AI log: every assistant conversation, its model calls (public.ai_interactions) and the changes
 * it proposed or made (public.ai_changes), with Undo. The automation's runs are listed with them,
 * one per run; they have model calls only.
 */
import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, MessageSquareShare, Search } from 'lucide-react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import { ChatLine } from '@/components/ai-assistant/ChatTranscript';
import { ProposalCard } from '@/components/ai-assistant/ProposalCard';
import { formatTokens, formatUsd } from '@/components/ai-assistant/format';
import { DashboardLayout } from '@/components/layout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { revertChangeRows } from '@/lib/ai/changes';
import {
  listConversations,
  loadConversationHistory,
  type ConversationHistory,
  type ConversationRow,
  type InteractionRow,
} from '@/lib/ai/history';
import { chatModelLabel } from '@/lib/ai/models';
import { findScope } from '@/lib/ai/scopes';

const PAGE_SIZE = 25;

function formatDate(value: string): string {
  return new Date(value).toLocaleString('en-AU', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** The scope of the runs the `automation` Edge Function logs. */
const AUTOMATION = 'automation';

function scopeLabel(id: string): string {
  return id === AUTOMATION ? 'Automation' : (findScope(id)?.label ?? id);
}

/** Who started it. The automation's scheduled runs have nobody. */
function startedBy(row: ConversationRow): string | undefined {
  return row.user_label ?? (row.scope === AUTOMATION && !row.user_id ? 'Schedule' : undefined);
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

function ConversationList() {
  const navigate = useNavigate();
  const [rows, setRows] = useState<ConversationRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    listConversations({ limit: PAGE_SIZE, offset: page * PAGE_SIZE, search: query })
      .then((result) => {
        if (cancelled) return;
        setRows(result.rows);
        setTotal(result.total);
        setError(null);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [page, query]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Conversations</CardTitle>
        <CardDescription>
          Every chat with the AI assistant and every automation run, newest first. Open one to see what was asked,
          every model call and its cost, and the changes it made.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <form
          className="flex max-w-md gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            setLoading(true);
            setPage(0);
            setQuery(search.trim());
          }}
        >
          <Input placeholder="Search titles" value={search} onChange={(event) => setSearch(event.target.value)} />
          <Button type="submit" variant="outline" aria-label="Search">
            <Search />
          </Button>
        </form>

        {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Last activity</th>
                <th className="px-3 py-2 font-medium">Conversation</th>
                <th className="px-3 py-2 font-medium">Scope</th>
                <th className="px-3 py-2 font-medium">By</th>
                <th className="px-3 py-2 font-medium">Model</th>
                <th className="px-3 py-2 text-right font-medium">Tokens</th>
                <th className="px-3 py-2 text-right font-medium">Cost</th>
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                    <Loader2 className="mx-auto h-5 w-5 animate-spin" />
                  </td>
                </tr>
              ) : rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-3 py-6 text-center text-muted-foreground">
                    No conversations yet.
                  </td>
                </tr>
              ) : (
                rows.map((row) => (
                  <tr
                    key={row.id}
                    className="cursor-pointer border-t hover:bg-muted/40"
                    onClick={() => navigate(`/ai-log/${row.id}`)}
                  >
                    <td className="whitespace-nowrap px-3 py-2 text-muted-foreground">{formatDate(row.updated_at)}</td>
                    <td className="max-w-md truncate px-3 py-2 font-medium">
                      <Link to={`/ai-log/${row.id}`} onClick={(event) => event.stopPropagation()}>
                        {row.title || '(untitled)'}
                      </Link>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{scopeLabel(row.scope)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{startedBy(row) ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2">{row.model ? chatModelLabel(row.model) : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">
                      {formatTokens(row.input_tokens + row.output_tokens)}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-right tabular-nums">{formatUsd(row.cost_usd)}</td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-end gap-2 text-sm text-muted-foreground">
          <span>
            Page {page + 1} of {pages} · {total} conversations
          </span>
          <Button
            variant="outline"
            size="icon-sm"
            disabled={page === 0 || loading}
            onClick={() => {
              setLoading(true);
              setPage(page - 1);
            }}
            aria-label="Previous page"
          >
            <ChevronLeft />
          </Button>
          <Button
            variant="outline"
            size="icon-sm"
            disabled={page + 1 >= pages || loading}
            onClick={() => {
              setLoading(true);
              setPage(page + 1);
            }}
            aria-label="Next page"
          >
            <ChevronRight />
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function shortJson(value: unknown): string {
  const text = JSON.stringify(
    value,
    // Images in tool results are long base64 strings; show their size only.
    (key, item) => (key === 'data' && typeof item === 'string' && item.length > 200 ? `(${item.length} chars)` : item),
    2,
  );
  return text.length > 40000 ? `${text.slice(0, 40000)}\n…` : text;
}

function InteractionRowView({ row }: { row: InteractionRow }) {
  const usage = row.usage ?? {};
  const input =
    (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
  return (
    <details className="rounded-md border">
      <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
        <span className="text-muted-foreground">{formatDate(row.created_at)}</span>
        <Badge variant="outline">{row.kind}</Badge>
        <span>{row.model ?? row.provider}</span>
        {row.effort && <span className="text-muted-foreground">{row.effort}</span>}
        {row.error ? (
          <span className="text-destructive">{row.error}</span>
        ) : (
          row.stop_reason && <span className="text-muted-foreground">{row.stop_reason}</span>
        )}
        <span className="ml-auto tabular-nums text-muted-foreground">
          {(row.kind === 'chat' || row.kind === 'task') && `${formatTokens(input)} in · ${formatTokens(usage.output_tokens ?? 0)} out · `}
          {formatUsd(row.cost_usd)}
          {row.duration_ms != null && ` · ${(row.duration_ms / 1000).toFixed(1)}s`}
        </span>
      </summary>
      <div className="grid gap-2 border-t p-3 lg:grid-cols-2">
        <div className="min-w-0">
          <p className="mb-1 text-xs font-medium text-muted-foreground">Input</p>
          <pre className="max-h-96 overflow-auto rounded bg-muted p-2 text-xs">{shortJson(row.input)}</pre>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-xs font-medium text-muted-foreground">Output</p>
          <pre className="max-h-96 overflow-auto rounded bg-muted p-2 text-xs">{shortJson(row.output)}</pre>
        </div>
      </div>
    </details>
  );
}

function ConversationDetail({ conversationId }: { conversationId: string }) {
  const { loadConversation } = useAiAssistant();
  const [history, setHistory] = useState<ConversationHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyProposal, setBusyProposal] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    loadConversationHistory(conversationId)
      .then((result) => {
        if (!cancelled) {
          setHistory(result);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, reloadKey]);

  const undo = useCallback(async (proposalId: string) => {
    const set = history?.proposals.find((item) => item.proposalId === proposalId);
    if (!set) return;
    if (!window.confirm(`Undo the applied changes of P${set.number}?`)) return;
    setBusyProposal(proposalId);
    try {
      const outcome = await revertChangeRows(set.rows.map((row) => ({ ...row })));
      if (outcome.failed) {
        toast.error(`Undid ${outcome.applied}, ${outcome.failed} could not be undone: ${outcome.failures[0]?.error ?? ''}`);
      } else {
        toast.success(`Undid ${outcome.applied} ${outcome.applied === 1 ? 'change' : 'changes'}.`);
      }
      if (outcome.revalidateError) toast.warning(`The website cache was not cleared: ${outcome.revalidateError}`);
      setReloadKey((key) => key + 1);
    } finally {
      setBusyProposal(null);
    }
  }, [history]);

  if (error) return <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>;
  if (!history) {
    return (
      <p className="flex items-center gap-2 text-sm text-muted-foreground">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </p>
    );
  }

  const { conversation, items, proposals, interactions } = history;
  const renderProposal = (proposalId: string) => {
    const set = proposals.find((item) => item.proposalId === proposalId);
    if (!set) return null;
    return <ProposalCard set={set} busy={busyProposal === proposalId} onUndo={() => void undo(proposalId)} />;
  };
  const changeCount = proposals.reduce((sum, set) => sum + set.rows.length, 0);
  const automated = conversation.scope === AUTOMATION;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <CardTitle className="truncate">{conversation.title || '(untitled)'}</CardTitle>
              <CardDescription>
                {scopeLabel(conversation.scope)} · {startedBy(conversation) ?? 'unknown admin'} · started{' '}
                {formatDate(conversation.created_at)} · {conversation.model ? chatModelLabel(conversation.model) : ''}
              </CardDescription>
              <p className="text-sm tabular-nums">
                {formatTokens(conversation.input_tokens)} tokens in · {formatTokens(conversation.output_tokens)} out ·{' '}
                <span className="font-medium">{formatUsd(conversation.cost_usd)}</span>
              </p>
            </div>
            {!automated && (
              <Button
                variant="outline"
                onClick={() =>
                  void loadConversation(conversation.id).catch((err: unknown) =>
                    toast.error(err instanceof Error ? err.message : String(err)),
                  )
                }
              >
                <MessageSquareShare />
                Open in assistant
              </Button>
            )}
          </div>
        </CardHeader>
      </Card>

      <Tabs defaultValue={automated ? 'calls' : 'chat'}>
        <TabsList>
          {!automated && (
            <>
              <TabsTrigger value="chat">Conversation</TabsTrigger>
              <TabsTrigger value="changes">Changes ({changeCount})</TabsTrigger>
            </>
          )}
          <TabsTrigger value="calls">Model calls ({interactions.length})</TabsTrigger>
        </TabsList>
        <TabsContent value="chat">
          <Card>
            <CardContent className="mx-auto max-w-3xl space-y-4 py-4">
              {items.length === 0 ? (
                <p className="text-sm text-muted-foreground">No completed steps in this conversation.</p>
              ) : (
                items.map((item) => <ChatLine key={item.id} item={item} renderProposal={renderProposal} />)
              )}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="changes" className="space-y-3">
          {proposals.length === 0 ? (
            <p className="text-sm text-muted-foreground">This conversation made no proposals.</p>
          ) : (
            proposals.map((set) => (
              <div key={set.proposalId} className="max-w-3xl">
                {renderProposal(set.proposalId)}
              </div>
            ))
          )}
        </TabsContent>
        <TabsContent value="calls" className="space-y-2">
          {interactions.map((row) => (
            <InteractionRowView key={row.id} row={row} />
          ))}
        </TabsContent>
      </Tabs>
    </div>
  );
}

export function AiLog() {
  const { conversationId } = useParams();
  return (
    <DashboardLayout title="AI log">
      <div className="space-y-4 pb-16">
        {conversationId && (
          <Button variant="ghost" size="sm" asChild>
            <Link to="/ai-log">
              <ArrowLeft />
              All conversations
            </Link>
          </Button>
        )}
        {conversationId ? <ConversationDetail key={conversationId} conversationId={conversationId} /> : <ConversationList />}
      </div>
    </DashboardLayout>
  );
}
