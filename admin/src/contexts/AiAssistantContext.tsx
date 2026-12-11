/**
 * The AI assistant's state and agent loop. Mounted above the routes, so a chat survives page
 * changes. Each model step goes through the admin-ai Edge Function; tools run here, in the
 * browser, with the admin's own Supabase session.
 */
import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useStorage } from '@/hooks/useStorage';
import { streamChatStep, type ChatStepResult } from '@/lib/ai/api';
import { applyChangeRows, logProposal, rejectChangeRows, revertChangeRows, type ApplyOutcome } from '@/lib/ai/changes';
import {
  describeServerTool,
  itemId,
  serverToolSummary,
  wrapWithNotes,
  type ChatItem,
  type ToolItem,
} from '@/lib/ai/chat-items';
import { loadConversationHistory } from '@/lib/ai/history';
import { dropUndownloadableImages } from '@/lib/ai/media-errors';
import { CHAT_MODELS, DEFAULT_CHAT_MODEL, DEFAULT_EFFORT, EFFORTS } from '@/lib/ai/models';
import { AI_SCOPES, findScope } from '@/lib/ai/scopes';
import type {
  AiMessage,
  AiScope,
  AiSystemBlock,
  AiToolResultBlock,
  AiToolUseBlock,
  AiUsage,
  ChangeRow,
  ChangeSet,
  ToolContext,
} from '@/lib/ai/types';

/** Model steps per admin message before the loop pauses (a scope can set its own). */
const MAX_STEPS = 25;
/** Resumes of a turn that the server paused (pause_turn) in a row, before the loop stops. */
const MAX_RESUMES = 4;
const RETRY_DELAYS_MS = [2000, 6000];

const STORAGE = {
  model: 'admin-ai-model',
  effort: 'admin-ai-effort',
  open: 'admin-ai-open',
  wide: 'admin-ai-wide',
};

export type AiUsageTotals = {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  /** Tokens sent in the last step: how full the context is. */
  contextTokens: number;
};

const ZERO_USAGE: AiUsageTotals = { inputTokens: 0, outputTokens: 0, costUsd: 0, contextTokens: 0 };

export type AiAssistantContextValue = {
  open: boolean;
  setOpen: (open: boolean) => void;
  wide: boolean;
  setWide: (wide: boolean) => void;

  scopes: AiScope[];
  scope: AiScope | undefined;
  setScope: (id: string) => void;
  model: string;
  setModel: (id: string) => void;
  effort: string;
  setEffort: (id: string) => void;
  autoApply: boolean;
  setAutoApply: (on: boolean) => void;

  conversationId: string;
  items: ChatItem[];
  proposals: Record<string, ChangeSet>;
  proposalBusy: Record<string, boolean>;
  busy: boolean;
  status: string | null;
  usage: AiUsageTotals;

  send: (text: string) => void;
  stop: () => void;
  newChat: () => void;
  loadConversation: (conversationId: string) => Promise<void>;
  applyProposal: (proposalId: string, rowKeys?: string[]) => Promise<void>;
  rejectProposal: (proposalId: string) => Promise<void>;
  undoProposal: (proposalId: string) => Promise<void>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const AiAssistantContext = createContext<AiAssistantContextValue | null>(null);

function readStored(key: string, allowed: string[], fallback: string): string {
  try {
    const value = localStorage.getItem(key);
    if (value && allowed.includes(value)) return value;
  } catch {
    // storage unavailable
  }
  return fallback;
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // storage unavailable
  }
}

function newConversationId(): string {
  return crypto.randomUUID();
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const timer = window.setTimeout(resolve, ms);
    signal.addEventListener('abort', () => {
      window.clearTimeout(timer);
      resolve();
    });
  });
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function toolUsesOf(message: AiMessage | undefined): string[] {
  if (!message || message.role !== 'assistant' || typeof message.content === 'string') return [];
  return message.content
    .filter((block) => block.type === 'tool_use')
    .map((block) => (block as { id: string }).id);
}

export function AiAssistantProvider({ children }: { children: ReactNode }) {
  const { uploadMedia } = useStorage();

  const [open, setOpenState] = useState(() => readStored(STORAGE.open, ['1', '0'], '0') === '1');
  const [wide, setWideState] = useState(() => readStored(STORAGE.wide, ['1', '0'], '0') === '1');
  const [scopeId, setScopeId] = useState<string | null>(null);
  const [model, setModelState] = useState(() =>
    readStored(STORAGE.model, CHAT_MODELS.map((m) => m.id), DEFAULT_CHAT_MODEL),
  );
  const [effort, setEffortState] = useState(() =>
    readStored(STORAGE.effort, EFFORTS.map((e) => e.id), DEFAULT_EFFORT),
  );
  const [autoApply, setAutoApplyState] = useState(false);
  const [conversationId, setConversationId] = useState(newConversationId);
  const [items, setItems] = useState<ChatItem[]>([]);
  // Read by tools while a reply runs.
  const itemsRef = useRef<ChatItem[]>([]);
  useEffect(() => {
    itemsRef.current = items;
  }, [items]);
  const [proposals, setProposals] = useState<Record<string, ChangeSet>>({});
  const [proposalBusy, setProposalBusy] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [usage, setUsage] = useState<AiUsageTotals>(ZERO_USAGE);

  // The loop reads the latest values through refs (it outlives the render that started it).
  const scopeRef = useRef<string | null>(null);
  const modelRef = useRef(model);
  const effortRef = useRef(effort);
  const autoApplyRef = useRef(false);
  const conversationRef = useRef(conversationId);
  const titleRef = useRef('');
  const messagesRef = useRef<AiMessage[]>([]);
  const systemRef = useRef<AiSystemBlock[] | null>(null);
  /** The code execution container the web tools filter results in; kept for later steps. */
  const containerRef = useRef<string | undefined>(undefined);
  const proposalsRef = useRef<Record<string, ChangeSet>>({});
  const proposalCounterRef = useRef(0);
  const notesRef = useRef<string[]>([]);
  const abortRef = useRef<AbortController | null>(null);
  const busyRef = useRef(false);
  /** The running loop, so a new chat can wait for a stopped one to wind down first. */
  const loopRef = useRef<Promise<void> | null>(null);

  // ---------------------------------------------------------------------------
  // Settings
  // ---------------------------------------------------------------------------

  const setOpen = useCallback((value: boolean) => {
    setOpenState(value);
    store(STORAGE.open, value ? '1' : '0');
  }, []);

  const setWide = useCallback((value: boolean) => {
    setWideState(value);
    store(STORAGE.wide, value ? '1' : '0');
  }, []);

  const setModel = useCallback((id: string) => {
    modelRef.current = id;
    setModelState(id);
    store(STORAGE.model, id);
  }, []);

  const setEffort = useCallback((id: string) => {
    effortRef.current = id;
    setEffortState(id);
    store(STORAGE.effort, id);
  }, []);

  const setAutoApply = useCallback((on: boolean) => {
    autoApplyRef.current = on;
    setAutoApplyState(on);
  }, []);

  // ---------------------------------------------------------------------------
  // Chat items and proposals
  // ---------------------------------------------------------------------------

  const addItem = useCallback((item: ChatItem) => setItems((prev) => [...prev, item]), []);

  const patchItem = useCallback((id: string, patch: Partial<ChatItem>) => {
    setItems((prev) => prev.map((item) => (item.id === id ? ({ ...item, ...patch } as ChatItem) : item)));
  }, []);

  const removeItem = useCallback((id: string) => setItems((prev) => prev.filter((item) => item.id !== id)), []);

  const addNotice = useCallback(
    (tone: 'error' | 'info', text: string) => addItem({ id: itemId(), kind: 'notice', tone, text }),
    [addItem],
  );

  const putProposal = useCallback((set: ChangeSet) => {
    proposalsRef.current = { ...proposalsRef.current, [set.proposalId]: set };
    setProposals(proposalsRef.current);
  }, []);

  const addNote = useCallback((note: string) => {
    notesRef.current.push(note);
  }, []);

  const addUsage = useCallback((stepUsage: AiUsage | undefined, costUsd: number) => {
    const input =
      (stepUsage?.input_tokens ?? 0) +
      (stepUsage?.cache_read_input_tokens ?? 0) +
      (stepUsage?.cache_creation_input_tokens ?? 0);
    const output = stepUsage?.output_tokens ?? 0;
    setUsage((prev) => ({
      inputTokens: prev.inputTokens + input,
      outputTokens: prev.outputTokens + output,
      costUsd: prev.costUsd + costUsd,
      contextTokens: input || prev.contextTokens,
    }));
  }, []);

  const addCost = useCallback((costUsd: number) => {
    setUsage((prev) => ({ ...prev, costUsd: prev.costUsd + costUsd }));
  }, []);

  /** Applies rows of a proposal (copies, so state is never changed in place). */
  const applyRows = useCallback(
    async (set: ChangeSet, rowKeys?: string[]): Promise<{ outcome: ApplyOutcome; rejected: number; set: ChangeSet }> => {
      const rows: ChangeRow[] = set.rows.map((row) => ({ ...row }));
      let current: ChangeSet = { ...set, rows };
      const refresh = () => {
        current = { ...current, rows: [...rows] };
        putProposal(current);
      };
      const chosen = rowKeys ? rows.filter((row) => rowKeys.includes(row.key)) : rows;
      const others = rowKeys ? rows.filter((row) => row.status === 'proposed' && !rowKeys.includes(row.key)) : [];
      const outcome = await applyChangeRows(chosen, uploadMedia, refresh);
      if (others.length) await rejectChangeRows(others, refresh);
      refresh();
      return { outcome, rejected: others.length, set: current };
    },
    [putProposal, uploadMedia],
  );

  // ---------------------------------------------------------------------------
  // Tools
  // ---------------------------------------------------------------------------

  const runTools = useCallback(
    async (
      scope: AiScope,
      toolUses: AiToolUseBlock[],
      options: { truncated: boolean; interactionId: number | null; signal: AbortSignal; itemByToolUse: Map<string, string> },
    ): Promise<AiToolResultBlock[]> => {
      const results = new Map<string, AiToolResultBlock>();
      const autoApplySnapshot = autoApplyRef.current;
      const context: ToolContext = {
        conversationId: conversationRef.current,
        scope: scope.id,
        autoApply: autoApplySnapshot,
        interactionId: options.interactionId,
        signal: options.signal,
        adminMessages: itemsRef.current.flatMap((item) => (item.kind === 'user' ? [item.text] : [])),
        uploadMedia,
        reportCost: addCost,
        messages: () => messagesRef.current,
        propose: async ({ tool, summary, rows, manualOnly }) => {
          proposalCounterRef.current += 1;
          const set: ChangeSet = {
            proposalId: crypto.randomUUID(),
            number: proposalCounterRef.current,
            tool,
            summary,
            rows: rows.map((row, index) => ({ ...row, key: String(index), status: 'proposed' as const })),
            interactionId: options.interactionId,
            createdAt: new Date().toISOString(),
            ...(manualOnly ? { manualOnly: true } : {}),
          };
          await logProposal(set, conversationRef.current);
          putProposal(set);
          if (!autoApplySnapshot || manualOnly) return set;
          const { set: applied } = await applyRows(set);
          return applied;
        },
      };

      const ensureItem = (use: AiToolUseBlock): string => {
        const existing = options.itemByToolUse.get(use.id);
        if (existing) return existing;
        const item: ToolItem = {
          id: itemId(),
          kind: 'tool',
          toolUseId: use.id,
          name: use.name,
          label: scope.describeToolCall(use.name),
          status: 'running',
        };
        options.itemByToolUse.set(use.id, item.id);
        addItem(item);
        return item.id;
      };

      const runOne = async (use: AiToolUseBlock) => {
        const id = ensureItem(use);
        if (options.truncated) {
          results.set(use.id, {
            type: 'tool_result',
            tool_use_id: use.id,
            content:
              'Your reply reached the output limit before this tool call was complete, so no tool ran. Send it again with a smaller input (split the job into several calls).',
            is_error: true,
          });
          patchItem(id, { status: 'error', summary: 'Cut off' } as Partial<ToolItem>);
          return;
        }
        setStatus(scope.describeToolCall(use.name));
        try {
          const result = await scope.runTool(use.name, use.input, context);
          results.set(use.id, {
            type: 'tool_result',
            tool_use_id: use.id,
            content: result.content,
            ...(result.isError ? { is_error: true } : {}),
          });
          patchItem(id, {
            status: result.isError ? 'error' : 'done',
            summary: result.summary,
            proposalId: result.proposalId,
          } as Partial<ToolItem>);
        } catch (err) {
          if (options.signal.aborted) return;
          results.set(use.id, {
            type: 'tool_result',
            tool_use_id: use.id,
            content: `The tool failed: ${errorText(err)}`,
            is_error: true,
          });
          patchItem(id, { status: 'error', summary: errorText(err) } as Partial<ToolItem>);
        }
      };

      // Consecutive read tools run together; each write tool runs on its own, in order.
      let batch: AiToolUseBlock[] = [];
      const flush = async () => {
        if (batch.length) await Promise.all(batch.map(runOne));
        batch = [];
      };
      for (const use of toolUses) {
        if (options.signal.aborted) break;
        if (scope.isWriteTool(use.name)) {
          await flush();
          if (options.signal.aborted) break;
          await runOne(use);
        } else {
          batch.push(use);
        }
      }
      if (!options.signal.aborted) await flush();

      return toolUses.map((use) => {
        const result = results.get(use.id);
        if (result) return result;
        const id = options.itemByToolUse.get(use.id);
        if (id) patchItem(id, { status: 'error', summary: 'Stopped' } as Partial<ToolItem>);
        return {
          type: 'tool_result',
          tool_use_id: use.id,
          content: 'The admin stopped the chat before this tool finished.',
          is_error: true,
        };
      });
    },
    [addCost, addItem, applyRows, patchItem, putProposal, uploadMedia],
  );

  // ---------------------------------------------------------------------------
  // One model step (streamed, retried when the error is temporary)
  // ---------------------------------------------------------------------------

  const runStep = useCallback(
    async (
      scope: AiScope,
      newMessageCount: number,
      signal: AbortSignal,
      itemByToolUse: Map<string, string>,
      continuation = false,
    ): Promise<ChatStepResult | null> => {
      let imagesDropped = 0;
      for (let attempt = 0; ; attempt++) {
        const createdItems: string[] = [];
        // Server tool calls (web search) of this attempt: their result comes later in the stream.
        const serverItems = new Map<string, string>();
        let assistantId: string | null = null;
        let text = '';
        let thinking = '';
        let frame = 0;

        const flush = () => {
          frame = 0;
          if (assistantId) patchItem(assistantId, { text, thinking } as Partial<ChatItem>);
        };
        const schedule = () => {
          if (!frame) frame = window.requestAnimationFrame(flush);
        };
        const ensureAssistant = () => {
          if (assistantId) return;
          assistantId = itemId();
          text = '';
          thinking = '';
          createdItems.push(assistantId);
          addItem({ id: assistantId, kind: 'assistant', text: '', thinking: '', streaming: true });
        };
        const closeAssistant = () => {
          if (frame) window.cancelAnimationFrame(frame);
          flush();
          if (assistantId) patchItem(assistantId, { streaming: false } as Partial<ChatItem>);
          assistantId = null;
        };

        setStatus(attempt === 0 ? 'Thinking…' : `Retrying (${attempt} of ${RETRY_DELAYS_MS.length})…`);
        let result: ChatStepResult;
        try {
          result = await streamChatStep(
            {
              conversationId: conversationRef.current,
              scope: scope.id,
              title: titleRef.current,
              model: modelRef.current,
              effort: effortRef.current,
              system: systemRef.current ?? [],
              tools: scope.tools,
              messages: messagesRef.current,
              newMessageCount,
              ...(continuation ? { continuation: true } : {}),
              ...(containerRef.current ? { container: containerRef.current } : {}),
            },
            (event) => {
              if (event.type === 'text') {
                ensureAssistant();
                text += event.delta;
                setStatus(null);
                schedule();
              } else if (event.type === 'thinking') {
                ensureAssistant();
                thinking += event.delta;
                schedule();
              } else if (event.type === 'tool_start') {
                closeAssistant();
                const item: ToolItem = {
                  id: itemId(),
                  kind: 'tool',
                  toolUseId: event.id,
                  name: event.name,
                  label: scope.describeToolCall(event.name),
                  status: 'running',
                };
                createdItems.push(item.id);
                itemByToolUse.set(event.id, item.id);
                addItem(item);
                setStatus(`${scope.describeToolCall(event.name)}…`);
              } else if (event.type === 'server_tool') {
                closeAssistant();
                const label = describeServerTool(event.name, event.input);
                const item: ToolItem = {
                  id: itemId(),
                  kind: 'tool',
                  toolUseId: event.id,
                  name: event.name,
                  label,
                  status: 'running',
                  server: true,
                };
                createdItems.push(item.id);
                serverItems.set(event.id, item.id);
                addItem(item);
                setStatus(`${label}…`);
              } else if (event.type === 'server_tool_done') {
                const id = serverItems.get(event.id);
                if (id) {
                  patchItem(id, {
                    status: event.error ? 'error' : 'done',
                    summary: serverToolSummary(event),
                  } as Partial<ToolItem>);
                }
                setStatus('Thinking…');
              }
            },
            signal,
          );
        } catch (err) {
          closeAssistant();
          if (signal.aborted) return null;
          result = { ok: false, error: errorText(err), retryable: true };
        }
        closeAssistant();

        if (result.ok) return result;

        // Drop what this attempt showed; a retry streams it again.
        for (const id of createdItems) removeItem(id);
        for (const [toolUseId, id] of [...itemByToolUse]) if (createdItems.includes(id)) itemByToolUse.delete(toolUseId);

        // An image Anthropic may not download (robots.txt) fails every step until it is taken out.
        if (imagesDropped < 2 && dropUndownloadableImages(messagesRef.current, result.error) > 0) {
          imagesDropped += 1;
          setStatus('An image could not be downloaded; trying again without it…');
          attempt -= 1;
          continue;
        }

        if (result.retryable && attempt < RETRY_DELAYS_MS.length && !signal.aborted) {
          setStatus(`Connection problem; retrying in ${RETRY_DELAYS_MS[attempt] / 1000}s…`);
          await sleep(RETRY_DELAYS_MS[attempt], signal);
          if (signal.aborted) return null;
          continue;
        }
        return result;
      }
    },
    [addItem, patchItem, removeItem],
  );

  // ---------------------------------------------------------------------------
  // The loop
  // ---------------------------------------------------------------------------

  /** Adds the admin's text; merges into an unanswered user message to keep turns alternating. */
  const appendUserText = useCallback((text: string) => {
    const history = messagesRef.current;
    const last = history[history.length - 1];
    const pending = toolUsesOf(last);
    if (pending.length) {
      history.push({
        role: 'user',
        content: [
          ...pending.map((id) => ({
            type: 'tool_result' as const,
            tool_use_id: id,
            content: 'The chat was stopped before this tool ran.',
            is_error: true,
          })),
          { type: 'text' as const, text },
        ],
      });
    } else if (last?.role === 'user') {
      const content = typeof last.content === 'string' ? [{ type: 'text' as const, text: last.content }] : last.content;
      history[history.length - 1] = { role: 'user', content: [...content, { type: 'text', text }] };
    } else {
      history.push({ role: 'user', content: text });
    }
  }, []);

  const send = useCallback(
    (userText: string) => {
      const scope = findScope(scopeRef.current);
      const trimmed = userText.trim();
      if (!scope || !trimmed || busyRef.current) return;

      const controller = new AbortController();
      abortRef.current = controller;
      busyRef.current = true;
      setBusy(true);
      addItem({ id: itemId(), kind: 'user', text: trimmed });

      loopRef.current = (async () => {
        try {
          if (!systemRef.current) {
            setStatus(scope.preparing ?? 'Getting ready…');
            systemRef.current = await scope.buildSystem();
          }
          if (!titleRef.current) titleRef.current = trimmed.slice(0, 80);
          const notes = notesRef.current.splice(0);
          appendUserText(wrapWithNotes(trimmed, notes));

          const itemByToolUse = new Map<string, string>();
          const maxSteps = scope.maxSteps ?? MAX_STEPS;
          let resumes = 0;
          for (let step = 0; ; step++) {
            if (controller.signal.aborted) break;
            if (step >= maxSteps) {
              addNotice('info', `Paused after ${maxSteps} steps. Send "continue" to carry on.`);
              break;
            }
            const continuation = resumes > 0;
            const result = await runStep(scope, continuation ? 0 : 1, controller.signal, itemByToolUse, continuation);
            if (!result) break;
            if (!result.ok) {
              addNotice('error', result.error);
              break;
            }

            const message = result.message;
            messagesRef.current.push({ role: 'assistant', content: message.content } as unknown as AiMessage);
            addUsage(message.usage, result.costUsd);
            if (message.container?.id) containerRef.current = message.container.id;

            if (message.stop_reason === 'refusal') {
              addNotice('error', 'The model declined this request. Try rewording it.');
              break;
            }
            // A long server tool turn (several web searches): send it back as it is and the
            // server carries on where it stopped.
            if (message.stop_reason === 'pause_turn') {
              resumes += 1;
              if (resumes > MAX_RESUMES) {
                addNotice('info', 'The web research went on for a long time, so it was paused. Send "continue" to carry on.');
                break;
              }
              continue;
            }
            resumes = 0;
            const toolUses = message.content.filter((block): block is AiToolUseBlock => block.type === 'tool_use');
            if (toolUses.length === 0) {
              if (message.stop_reason === 'max_tokens') {
                addNotice('info', 'The reply reached the output limit. Ask the assistant to continue.');
              }
              break;
            }
            const toolResults = await runTools(scope, toolUses, {
              truncated: message.stop_reason === 'max_tokens',
              interactionId: result.interactionId,
              signal: controller.signal,
              itemByToolUse,
            });
            messagesRef.current.push({ role: 'user', content: toolResults });
            if (controller.signal.aborted) break;
          }
        } catch (err) {
          if (!controller.signal.aborted) addNotice('error', errorText(err));
        } finally {
          if (controller.signal.aborted) addNotice('info', 'Stopped.');
          busyRef.current = false;
          abortRef.current = null;
          setBusy(false);
          setStatus(null);
        }
      })();
    },
    [addItem, addNotice, addUsage, appendUserText, runStep, runTools],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  const resetChat = useCallback(async (id: string) => {
    abortRef.current?.abort();
    if (loopRef.current) await loopRef.current;
    loopRef.current = null;
    conversationRef.current = id;
    setConversationId(id);
    titleRef.current = '';
    messagesRef.current = [];
    systemRef.current = null;
    containerRef.current = undefined;
    proposalsRef.current = {};
    proposalCounterRef.current = 0;
    notesRef.current = [];
    autoApplyRef.current = false;
    setAutoApplyState(false);
    setItems([]);
    setProposals({});
    setProposalBusy({});
    setUsage(ZERO_USAGE);
    setStatus(null);
  }, []);

  const newChat = useCallback(() => {
    void resetChat(newConversationId());
  }, [resetChat]);

  const setScope = useCallback(
    (id: string) => {
      if (id === scopeRef.current) return;
      scopeRef.current = id;
      setScopeId(id);
      void resetChat(newConversationId());
    },
    [resetChat],
  );

  const loadConversation = useCallback(
    async (id: string) => {
      const history = await loadConversationHistory(id);
      await resetChat(id);
      const scope = findScope(history.conversation.scope);
      scopeRef.current = scope?.id ?? null;
      setScopeId(scope?.id ?? null);
      if (history.conversation.model && CHAT_MODELS.some((m) => m.id === history.conversation.model)) {
        setModel(history.conversation.model);
      }
      titleRef.current = history.conversation.title ?? '';
      messagesRef.current = history.messages;
      systemRef.current = history.system;
      const byId = Object.fromEntries(history.proposals.map((set) => [set.proposalId, set]));
      proposalsRef.current = byId;
      proposalCounterRef.current = history.proposals.reduce((max, set) => Math.max(max, set.number), 0);
      setProposals(byId);
      setItems(history.items);
      const lastStep = [...history.interactions].reverse().find((step) => step.kind === 'chat' && !step.error);
      const lastUsage = lastStep?.usage ?? {};
      setUsage({
        inputTokens: history.conversation.input_tokens,
        outputTokens: history.conversation.output_tokens,
        costUsd: history.conversation.cost_usd,
        contextTokens:
          (lastUsage.input_tokens ?? 0) + (lastUsage.cache_read_input_tokens ?? 0) + (lastUsage.cache_creation_input_tokens ?? 0),
      });
      setOpen(true);
    },
    [resetChat, setModel, setOpen],
  );

  // ---------------------------------------------------------------------------
  // Admin actions on proposals
  // ---------------------------------------------------------------------------

  const withProposal = useCallback(
    async (proposalId: string, action: (set: ChangeSet) => Promise<void>) => {
      const set = proposalsRef.current[proposalId];
      if (!set) return;
      setProposalBusy((prev) => ({ ...prev, [proposalId]: true }));
      try {
        await action(set);
      } catch (err) {
        toast.error(errorText(err));
      } finally {
        setProposalBusy((prev) => ({ ...prev, [proposalId]: false }));
      }
    },
    [],
  );

  const reportOutcome = useCallback((verb: string, outcome: ApplyOutcome) => {
    if (outcome.failed) {
      toast.error(`${verb} ${outcome.applied}, ${outcome.failed} failed: ${outcome.failures[0]?.error ?? ''}`);
    } else {
      toast.success(`${verb} ${plural(outcome.applied, 'change')}.`);
    }
    if (outcome.revalidateError) toast.warning(`Saved, but the website cache was not cleared: ${outcome.revalidateError}`);
  }, []);

  const applyProposal = useCallback(
    (proposalId: string, rowKeys?: string[]) =>
      withProposal(proposalId, async (set) => {
        const { outcome, rejected } = await applyRows(set, rowKeys);
        reportOutcome('Applied', outcome);
        const parts = [`the admin applied ${plural(outcome.applied, 'change')}`];
        if (rejected) parts.push(`rejected ${rejected}`);
        if (outcome.failed) {
          parts.push(
            `${outcome.failed} failed (${outcome.failures.map((f) => `${f.label}: ${f.error}`).join('; ')})`,
          );
        }
        addNote(`P${set.number} (${set.tool}): ${parts.join(', ')}.`);
      }),
    [addNote, applyRows, reportOutcome, withProposal],
  );

  const rejectProposal = useCallback(
    (proposalId: string) =>
      withProposal(proposalId, async (set) => {
        const rows = set.rows.map((row) => ({ ...row }));
        await rejectChangeRows(rows);
        putProposal({ ...set, rows });
        addNote(`P${set.number} (${set.tool}): the admin rejected it.`);
      }),
    [addNote, putProposal, withProposal],
  );

  const undoProposal = useCallback(
    (proposalId: string) =>
      withProposal(proposalId, async (set) => {
        const rows = set.rows.map((row) => ({ ...row }));
        const outcome = await revertChangeRows(rows);
        putProposal({ ...set, rows });
        reportOutcome('Undid', outcome);
        addNote(
          `P${set.number} (${set.tool}): the admin undid ${plural(outcome.applied, 'change')}${
            outcome.failed ? `; ${outcome.failed} could not be undone` : ''
          }.`,
        );
      }),
    [addNote, putProposal, reportOutcome, withProposal],
  );

  const value = useMemo<AiAssistantContextValue>(
    () => ({
      open,
      setOpen,
      wide,
      setWide,
      scopes: AI_SCOPES,
      scope: findScope(scopeId),
      setScope,
      model,
      setModel,
      effort,
      setEffort,
      autoApply,
      setAutoApply,
      conversationId,
      items,
      proposals,
      proposalBusy,
      busy,
      status,
      usage,
      send,
      stop,
      newChat,
      loadConversation,
      applyProposal,
      rejectProposal,
      undoProposal,
    }),
    [
      open,
      setOpen,
      wide,
      setWide,
      scopeId,
      setScope,
      model,
      setModel,
      effort,
      setEffort,
      autoApply,
      setAutoApply,
      conversationId,
      items,
      proposals,
      proposalBusy,
      busy,
      status,
      usage,
      send,
      stop,
      newChat,
      loadConversation,
      applyProposal,
      rejectProposal,
      undoProposal,
    ],
  );

  return <AiAssistantContext.Provider value={value}>{children}</AiAssistantContext.Provider>;
}
