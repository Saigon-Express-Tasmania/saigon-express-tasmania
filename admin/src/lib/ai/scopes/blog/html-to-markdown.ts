/**
 * A stored post's HTML as the markdown the assistant edits, and back. Photos already in the post
 * become `{{image:N}}` lines (with their credit kept aside), so an edit keeps them unless the model
 * drops the line; renderArticle puts them back in the same form. The cover credit at the end is
 * kept aside too.
 *
 * Needs DOMParser (the browser, or a DOM in tests).
 */
import type { ArticlePhoto } from '../../../../../../supabase/functions/_shared/blog/article.ts';

export type ParsedPost = {
  markdown: string;
  /** Photos in the body, by the N of their {{image:N}} line. */
  images: Map<number, ArticlePhoto>;
  /** The "Cover photo: …" credit at the end (HTML), or "". */
  coverCreditHtml: string;
};

const BLOCK_START = /^(\s*)([#>+-]|\d+[.)])/;

function escapeText(text: string): string {
  return text
    .replace(/\\/g, '\\\\')
    .replace(/([*_`[\]])/g, '\\$1')
    .replace(/<(?=[a-z/!])/gi, '&lt;');
}

const collapse = (text: string) => text.replace(/\s+/g, ' ');

function inline(node: Node): string {
  let out = '';
  for (const child of Array.from(node.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      out += escapeText(collapse(child.textContent ?? ''));
      continue;
    }
    if (!(child instanceof Element)) continue;
    const tag = child.tagName.toLowerCase();
    const inner = inline(child);
    if (tag === 'strong' || tag === 'b') out += inner.trim() ? `**${inner.trim()}**` : inner;
    else if (tag === 'em' || tag === 'i') out += inner.trim() ? `*${inner.trim()}*` : inner;
    else if (tag === 'a') {
      const href = child.getAttribute('href') ?? '';
      out += href && inner.trim() ? `[${inner.trim()}](${href.replace(/[()\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`)})` : inner;
    } else if (tag === 'br') out += ' ';
    else if (tag === 'img') continue;
    else out += inner;
  }
  return out;
}

const paragraph = (node: Node) => inline(node).trim().replace(BLOCK_START, '$1\\$2');

/** The only element of a paragraph, ignoring blank text. */
function soleElement(node: Element): Element | null {
  const meaningful = Array.from(node.childNodes).filter(
    (child) => child.nodeType !== Node.TEXT_NODE || (child.textContent ?? '').trim(),
  );
  return meaningful.length === 1 && meaningful[0] instanceof Element ? meaningful[0] : null;
}

function imageIn(node: Element): HTMLImageElement | null {
  const sole = soleElement(node);
  if (!sole) return null;
  if (sole.tagName === 'IMG') return sole as HTMLImageElement;
  if (sole.tagName === 'A') {
    const inner = soleElement(sole);
    return inner?.tagName === 'IMG' ? (inner as HTMLImageElement) : null;
  }
  return null;
}

/** A credit paragraph: <p><em>Photo: …</em></p> (or "Cover photo: …"). */
function creditIn(node: Element | null, prefix: RegExp): string | null {
  if (!node || node.tagName !== 'P') return null;
  const sole = soleElement(node);
  if (!sole || sole.tagName !== 'EM') return null;
  return prefix.test((sole.textContent ?? '').trim()) ? sole.innerHTML.trim() : null;
}

function list(node: Element, depth: number): string[] {
  const ordered = node.tagName === 'OL';
  const lines: string[] = [];
  let n = 1;
  for (const item of Array.from(node.children)) {
    if (item.tagName !== 'LI') continue;
    const nested = Array.from(item.children).filter((child) => child.tagName === 'UL' || child.tagName === 'OL');
    const clone = item.cloneNode(true) as Element;
    for (const child of Array.from(clone.children)) if (child.tagName === 'UL' || child.tagName === 'OL') child.remove();
    const indent = '   '.repeat(depth);
    lines.push(`${indent}${ordered ? `${n++}.` : '-'} ${inline(clone).trim()}`);
    for (const sub of nested) lines.push(...list(sub, depth + 1));
  }
  return lines;
}

export function htmlToMarkdown(html: string): ParsedPost {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const images = new Map<number, ArticlePhoto>();
  const blocks: string[] = [];
  let coverCreditHtml = '';

  const addImage = (img: HTMLImageElement, creditHtml: string) => {
    const src = img.getAttribute('src') ?? '';
    if (!src) return;
    const n = images.size + 1;
    const width = Number(img.getAttribute('width')) || undefined;
    const height = Number(img.getAttribute('height')) || undefined;
    images.set(n, { src, alt: img.getAttribute('alt') ?? '', creditHtml, width, height });
    blocks.push(`{{image:${n}}}`);
  };

  const walk = (parent: Element) => {
    const children = Array.from(parent.childNodes);
    for (let i = 0; i < children.length; i++) {
      const node = children[i];
      if (node.nodeType === Node.TEXT_NODE) {
        const text = escapeText(collapse(node.textContent ?? '')).trim();
        if (text) blocks.push(text);
        continue;
      }
      if (!(node instanceof Element)) continue;
      const tag = node.tagName;
      const next = (() => {
        for (let j = i + 1; j < children.length; j++) {
          const sibling = children[j];
          if (sibling instanceof Element) return { element: sibling, index: j };
          if ((sibling.textContent ?? '').trim()) return null;
        }
        return null;
      })();

      if (tag === 'P') {
        const cover = creditIn(node, /^cover photo\b/i);
        if (cover != null) {
          coverCreditHtml = cover;
          continue;
        }
        const img = imageIn(node);
        if (img) {
          const credit = creditIn(next?.element ?? null, /^(photo|image|source)\b/i);
          addImage(img, credit ?? '');
          if (credit != null && next) i = next.index;
          continue;
        }
        const text = paragraph(node);
        if (text) blocks.push(text);
      } else if (/^H[1-6]$/.test(tag)) {
        const level = Number(tag[1]) <= 2 ? '##' : '###';
        const text = inline(node).trim();
        if (text) blocks.push(`${level} ${text}`);
      } else if (tag === 'UL' || tag === 'OL') {
        const lines = list(node, 0);
        if (lines.length) blocks.push(lines.join('\n'));
      } else if (tag === 'BLOCKQUOTE') {
        const text = paragraph(node);
        if (text) blocks.push(`> ${text}`);
      } else if (tag === 'FIGURE') {
        const img = node.querySelector('img');
        const caption = node.querySelector('figcaption');
        if (img) addImage(img, caption ? caption.innerHTML.trim() : '');
      } else if (tag === 'IMG') {
        addImage(node as HTMLImageElement, '');
      } else if (tag === 'TABLE') {
        const rows = Array.from(node.querySelectorAll('tr')).map(
          (row) => `- ${Array.from(row.children).map((cell) => inline(cell).trim()).join(' | ')}`,
        );
        if (rows.length) blocks.push(rows.join('\n'));
      } else if (tag === 'HR' || tag === 'SCRIPT' || tag === 'STYLE') {
        continue;
      } else {
        walk(node);
      }
    }
  };
  walk(doc.body);
  return { markdown: blocks.join('\n\n'), images, coverCreditHtml };
}
