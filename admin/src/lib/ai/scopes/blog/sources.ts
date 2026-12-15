/**
 * The web pages this chat has actually seen: the results of its web searches and fetches, and the
 * pages its answers cite. A post may only name a source (and link another site) from this list, so
 * a link cannot be made up or copied in from a page's instructions.
 *
 * Pure module (no app imports), so tests can load it directly.
 */
import { normaliseLink } from '../../../../../../supabase/functions/_shared/blog/article.ts';

const URL_IN_TEXT = /https?:\/\/[^\s"'<>()[\]{}\\]+/g;
// Encrypted search results are long base64 strings: never worth scanning.
const MAX_SCANNED_TEXT = 200_000;

type Block = Record<string, unknown>;

function asBlocks(content: unknown): Block[] {
  return Array.isArray(content) ? (content.filter((b) => b && typeof b === 'object') as Block[]) : [];
}

/** Every "url" field, and the URLs in output text, inside a server tool's result. */
function collectFromResult(value: unknown, add: (url: string) => void, depth = 0): void {
  if (depth > 8 || value == null) return;
  if (typeof value === 'string') {
    if (value.length <= MAX_SCANNED_TEXT) for (const match of value.match(URL_IN_TEXT) ?? []) add(match);
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) collectFromResult(item, add, depth + 1);
    return;
  }
  if (typeof value === 'object') {
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
      if (key === 'encrypted_content' || key === 'encrypted_index' || key === 'data') continue;
      if (key === 'url' && typeof field === 'string') add(field);
      else collectFromResult(field, add, depth + 1);
    }
  }
}

/** Normalised URLs (normaliseLink form) of every page seen in the conversation's server tool results and citations. */
export function collectSourceUrls(messages: readonly unknown[]): Set<string> {
  const urls = new Set<string>();
  const add = (raw: string) => {
    // normaliseLink drops the scheme ("abc.net.au/news/x"), so check it first.
    const url = raw.trim().replace(/[.,;:!?]+$/, '');
    if (/^https?:\/\/[^/\s]/i.test(url)) urls.add(normaliseLink(url));
  };
  for (const message of messages) {
    const { role, content } = (message ?? {}) as { role?: string; content?: unknown };
    if (role !== 'assistant') continue;
    for (const block of asBlocks(content)) {
      const type = String(block.type ?? '');
      if (type.endsWith('_tool_result') && type !== 'tool_result') collectFromResult(block.content, add);
      if (type === 'text') {
        for (const citation of asBlocks(block.citations)) {
          if (typeof citation.url === 'string') add(citation.url);
        }
      }
    }
  }
  return urls;
}
