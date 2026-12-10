/**
 * What the assistant panel shows: a flat list of chat items, built while a chat runs or rebuilt
 * from the API messages of a logged conversation.
 */
import type { AiContentBlock, AiMessage } from './types';

export type ChatItem =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'assistant'; text: string; thinking: string; streaming: boolean }
  | {
      id: string;
      kind: 'tool';
      toolUseId: string;
      name: string;
      label: string;
      status: 'running' | 'done' | 'error';
      summary?: string;
      proposalId?: string;
      /** A server tool (web search or fetch), run by Anthropic rather than here. */
      server?: boolean;
    }
  | { id: string; kind: 'notice'; tone: 'error' | 'info'; text: string };

export type ToolItem = Extract<ChatItem, { kind: 'tool' }>;
export type AssistantItem = Extract<ChatItem, { kind: 'assistant' }>;

let counter = 0;
export function itemId(): string {
  counter += 1;
  return `item-${Date.now().toString(36)}-${counter}`;
}

const NOTES = /^<proposal_updates>[\s\S]*?<\/proposal_updates>\s*/;

/** The admin's own words, without the proposal notes the app adds in front. */
export function visibleUserText(text: string): string {
  return text.replace(NOTES, '').trim();
}

export function wrapWithNotes(text: string, notes: string[]): string {
  if (notes.length === 0) return text;
  return `<proposal_updates>\n${notes.join('\n')}\n</proposal_updates>\n\n${text}`;
}

type Block = { type: string; [key: string]: unknown };

function blocksOf(message: AiMessage | { role: string; content: unknown }): Block[] {
  if (typeof message.content === 'string') return [{ type: 'text', text: message.content }];
  return (message.content ?? []) as Block[];
}

function toolResultText(block: Block): string {
  const content = block.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => (part as Block).type === 'text')
      .map((part) => String((part as Block).text ?? ''))
      .join('\n');
  }
  return '';
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url.slice(0, 60);
  }
}

/** The chat line of a server tool call: "Searched the web: "pho broth"". */
export function describeServerTool(name: string, input: { query?: unknown; url?: unknown } = {}): string {
  if (name === 'web_search') {
    return typeof input.query === 'string' && input.query ? `Searched the web: "${input.query}"` : 'Searched the web';
  }
  if (name === 'web_fetch') {
    return typeof input.url === 'string' && input.url ? `Read a page on ${hostOf(input.url)}` : 'Read a web page';
  }
  if (name.includes('code_execution')) return 'Filtered the search results';
  return name;
}

/** One line for a server tool's result: "8 results", or Anthropic's error code. */
export function serverToolSummary(result: { error?: string; count?: number }): string {
  if (result.error) return `Failed: ${result.error.replace(/_/g, ' ')}`;
  if (typeof result.count === 'number') return `${result.count} result${result.count === 1 ? '' : 's'}`;
  return 'Done';
}

/** "Proposal P3 …" in a write tool's result. */
export function proposalNumberIn(text: string): number | null {
  const match = /Proposal P(\d+)\b/.exec(text);
  return match ? Number(match[1]) : null;
}

/**
 * Chat items for a list of API messages. `proposalIdByNumber` links write tools to their
 * proposal cards; `describe` labels tool calls.
 */
export function itemsFromMessages(
  messages: Array<AiMessage | { role: string; content: unknown }>,
  describe: (name: string) => string,
  proposalIdByNumber: Map<number, string>,
): ChatItem[] {
  const items: ChatItem[] = [];
  const tools = new Map<string, ToolItem>();

  for (const message of messages) {
    const blocks = blocksOf(message);
    if (message.role === 'assistant') {
      const text = blocks
        .filter((block) => block.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('\n\n')
        .trim();
      const thinking = blocks
        .filter((block) => block.type === 'thinking')
        .map((block) => String(block.thinking ?? ''))
        .join('\n\n')
        .trim();
      if (text || thinking) items.push({ id: itemId(), kind: 'assistant', text, thinking, streaming: false });
      for (const block of blocks.filter((b) => b.type === 'server_tool_use')) {
        const result = blocks.find((b) => b.type !== 'server_tool_use' && b.tool_use_id === block.id);
        const content = result?.content as unknown;
        const error =
          content && typeof content === 'object' && !Array.isArray(content)
            ? (content as { error_code?: string }).error_code
            : undefined;
        items.push({
          id: itemId(),
          kind: 'tool',
          toolUseId: String(block.id ?? ''),
          name: String(block.name ?? ''),
          label: describeServerTool(String(block.name ?? ''), (block.input ?? {}) as { query?: string; url?: string }),
          // A paused turn can end before the result; it then comes with the next message.
          status: error ? 'error' : 'done',
          summary: result ? serverToolSummary({ error, count: Array.isArray(content) ? content.length : undefined }) : undefined,
          server: true,
        });
      }
      for (const block of blocks.filter((b) => b.type === 'tool_use')) {
        const name = String(block.name ?? '');
        const item: ToolItem = {
          id: itemId(),
          kind: 'tool',
          toolUseId: String(block.id ?? ''),
          name,
          label: describe(name),
          status: 'running',
        };
        tools.set(item.toolUseId, item);
        items.push(item);
      }
      continue;
    }

    for (const block of blocks) {
      if (block.type === 'tool_result') {
        const item = tools.get(String(block.tool_use_id ?? ''));
        if (!item) continue;
        const text = toolResultText(block);
        item.status = block.is_error ? 'error' : 'done';
        item.summary = text.split('\n')[0]?.slice(0, 160);
        const number = proposalNumberIn(text);
        if (number != null) item.proposalId = proposalIdByNumber.get(number);
      }
    }
    const text = visibleUserText(
      blocks
        .filter((block) => block.type === 'text')
        .map((block) => String(block.text ?? ''))
        .join('\n\n'),
    );
    if (text) items.push({ id: itemId(), kind: 'user', text });
  }

  // Tool calls with no result: the chat was stopped while they ran.
  for (const item of tools.values()) if (item.status === 'running') item.status = 'error';
  return items;
}

/** The text of an assistant message, for the chat. */
export function assistantText(content: AiContentBlock[]): string {
  return content
    .filter((block) => block.type === 'text')
    .map((block) => (block as { text: string }).text)
    .join('\n\n')
    .trim();
}
