/**
 * Markdown → article HTML for blog posts written by the generator (scripts/generate-blog-post.mjs)
 * and the admin AI assistant's Blog scope.
 *
 * `blog_posts.content` is rendered with dangerouslySetInnerHTML (src/views/NewsItem.tsx), so the
 * renderer below only ever writes the markup the article styles cover and the admin's editor keeps:
 * p, h2, h3, ul, ol, li, strong, em, a, img, br. Raw HTML in the markdown loses its tags; tables,
 * code, markdown images and rules become plain text; h1 becomes h2 and h4-h6 become h3. Links are
 * kept only when they are allowed (see RenderOptions), so an invented page or source can't slip in.
 *
 * Runs in Node (type stripping) and in the admin (Vite): no Node or DOM APIs.
 */

import { Marked, type Tokens } from "marked";

export type ArticlePhoto = { src: string; alt: string; creditHtml: string; width?: number; height?: number };

export type RenderOptions = {
  /** New photos, by the N of their {{photo:N}} line. */
  photos?: Map<number, ArticlePhoto>;
  /** Photos already in the post, by the N of their {{image:N}} line (see html-to-markdown). */
  images?: Map<number, ArticlePhoto>;
  /** Credit for the cover photo, put at the end. */
  coverCreditHtml?: string;
  /** e.g. "saigonexpress.com.au": absolute links to it become site paths. */
  siteHost?: string;
  /** Site paths the article may link (normaliseLink form). Omit to allow any. */
  allowedInternal?: Set<string> | null;
  /** Other sites' URLs the article may link (normaliseLink form). Omit to allow any; an empty set allows none. */
  allowedExternal?: Set<string> | null;
};

export type RenderResult = {
  html: string;
  /** Links that were not allowed: their text was kept. */
  removedLinks: string[];
  internalLinks: string[];
  externalLinks: string[];
  photoSlots: number[];
  imageSlots: number[];
  /** "photo:3" when there is a slot line without a photo, or the same slot twice. */
  missingSlots: string[];
  /** Slot tokens inside a sentence or list, which were dropped. */
  misplacedSlots: number;
  /** Markdown the site can't show, made into text: "html", "table", "image", "code", "h1", "rule", "quote". */
  stripped: string[];
};

const SLOT_LINE = /^[ \t]*\{\{\s*(photo|image)\s*:\s*(\d+)\s*\}\}[ \t]*$/gim;
const SLOT_TOKEN = /\{\{\s*(?:photo|image)\s*:\s*\d+\s*\}\}/gi;
const SLOT_MARKER = /<p>\s*XXSLOT(PHOTO|IMAGE)(\d+)XX\s*<\/p>/g;

export function escapeHtml(value: unknown): string {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** "Bánh Mì" / "Chef's Suggestions" → "banh-mi" / "chef-s-suggestions" (same as src/lib/seo-metadata.ts). */
export function seoSlug(value: unknown): string {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * A slug from the title that no other post has. Apostrophes, soft hyphens and
 * zero-width characters are dropped first, so "Hobart's" gives "hobarts"
 * (same rule as the admin's `slugFromName` in admin/src/lib/slug.ts).
 */
export function uniqueSlug(title: string, taken: Iterable<string>): string {
  let base = seoSlug(String(title ?? "").replace(/['\u2019\u02BC\u00AD\u200B-\u200D\u2060\uFEFF]/g, ""));
  if (base.length > 80) base = base.slice(0, 80).replace(/-[^-]*$/, "");
  base ||= "article";
  const used = new Set(taken);
  let slug = base;
  for (let n = 2; used.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

export function cleanTags(tags: unknown): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of Array.isArray(tags) ? tags : []) {
    const tag = String(raw).replace(/^#+/, "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!tag || seen.has(tag.toLowerCase())) continue;
    seen.add(tag.toLowerCase());
    out.push(tag);
  }
  return out.slice(0, 10);
}

export function cutExcerpt(text: unknown, max = 160): string {
  const collapsed = String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (collapsed.length <= max) return collapsed;
  const cut = collapsed.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`;
}

/** Comparable form of a link: no trailing slash or #fragment; host lowercased, no "www.". */
export function normaliseLink(href: unknown): string {
  const value = String(href ?? "").trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      return `${url.hostname.replace(/^www\./, "").toLowerCase()}${url.pathname.replace(/\/+$/, "")}${url.search}`;
    } catch {
      return value;
    }
  }
  return value.replace(/#.*$/, "").replace(/(.)\/+(\?|$)/, "$1$2");
}

export function htmlToText(html: unknown): string {
  return String(html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Words of body text, without the photo credits. */
export function wordCount(html: unknown): number {
  const body = String(html ?? "").replace(/<p><em>(?:Cover photo|Photo):[\s\S]*?<\/em><\/p>/g, " ");
  const text = htmlToText(body);
  return text ? text.split(" ").length : 0;
}

function photoHtml(photo: ArticlePhoto): string {
  const credit = photo.creditHtml ? `<p><em>${photo.creditHtml}</em></p>` : "";
  // width/height keep the photo's space before it loads (no layout shift).
  const size =
    photo.width && photo.height && photo.width > 0 && photo.height > 0
      ? ` width="${Math.round(photo.width)}" height="${Math.round(photo.height)}"`
      : "";
  return `<p><img src="${escapeHtml(photo.src)}" alt="${escapeHtml(photo.alt)}"${size} loading="lazy" /></p>${credit}`;
}

/** Renders the article. Never throws on odd markdown: what it can't show becomes text. */
export function renderArticle(markdown: string, options: RenderOptions = {}): RenderResult {
  const {
    photos = new Map(),
    images = new Map(),
    coverCreditHtml = "",
    siteHost = "",
    allowedInternal,
    allowedExternal,
  } = options;
  const host = siteHost.replace(/^www\./, "").toLowerCase();
  const stripped = new Set<string>();
  const removedLinks: string[] = [];
  const internalLinks = new Set<string>();
  const externalLinks = new Set<string>();

  const renderLink = (href: string, text: string): string => {
    let target = href.trim();
    if (/^https?:\/\//i.test(target)) {
      try {
        const url = new URL(target);
        if (host && url.hostname.replace(/^www\./, "").toLowerCase() === host) {
          target = `${url.pathname}${url.search}` || "/";
        }
      } catch {
        removedLinks.push(href);
        return text;
      }
    }
    if (target.startsWith("/") && !target.startsWith("//")) {
      const path = normaliseLink(target) || "/";
      if (allowedInternal && !allowedInternal.has(path)) {
        removedLinks.push(href);
        return text;
      }
      internalLinks.add(path);
      return `<a href="${escapeHtml(path)}">${text}</a>`;
    }
    if (/^https:\/\//i.test(target) || /^http:\/\//i.test(target)) {
      const key = normaliseLink(target);
      if (allowedExternal && !allowedExternal.has(key)) {
        removedLinks.push(href);
        return text;
      }
      externalLinks.add(key);
      return `<a href="${escapeHtml(target)}" target="_blank" rel="noopener noreferrer">${text}</a>`;
    }
    // mailto:, javascript:, #anchors and anything else: text only.
    removedLinks.push(href);
    return text;
  };

  const marked = new Marked({
    async: false,
    gfm: true,
    breaks: false,
    renderer: {
      heading({ tokens, depth }) {
        if (depth === 1) stripped.add("h1");
        const tag = depth <= 2 ? "h2" : "h3";
        return `<${tag}>${this.parser.parseInline(tokens)}</${tag}>\n`;
      },
      paragraph({ tokens }) {
        const inner = this.parser.parseInline(tokens).trim();
        return inner ? `<p>${inner}</p>\n` : "";
      },
      list(token) {
        const tag = token.ordered ? "ol" : "ul";
        return `<${tag}>\n${token.items.map((item) => this.listitem(item)).join("")}</${tag}>\n`;
      },
      checkbox() {
        return "";
      },
      blockquote({ tokens }) {
        stripped.add("quote");
        return this.parser.parse(tokens);
      },
      code({ text }) {
        stripped.add("code");
        return `<p>${escapeHtml(text)}</p>\n`;
      },
      codespan({ text }) {
        stripped.add("code");
        return escapeHtml(text);
      },
      html(token) {
        stripped.add("html");
        const plain = token.text.replace(/<[^>]*>/g, "").trim();
        if (!plain) return "";
        return "block" in token && token.block ? `<p>${escapeHtml(plain)}</p>\n` : escapeHtml(plain);
      },
      hr() {
        stripped.add("rule");
        return "";
      },
      table(token: Tokens.Table) {
        stripped.add("table");
        const row = (cells: Tokens.TableCell[]) =>
          `<li>${cells.map((cell) => this.parser.parseInline(cell.tokens)).join(" – ")}</li>\n`;
        return `<ul>\n${row(token.header)}${token.rows.map(row).join("")}</ul>\n`;
      },
      image({ text }) {
        stripped.add("image");
        return escapeHtml(text);
      },
      link({ href, tokens }) {
        return renderLink(href, this.parser.parseInline(tokens));
      },
      strong({ tokens }) {
        return `<strong>${this.parser.parseInline(tokens)}</strong>`;
      },
      em({ tokens }) {
        return `<em>${this.parser.parseInline(tokens)}</em>`;
      },
      del({ tokens }) {
        return this.parser.parseInline(tokens);
      },
      br() {
        return "<br>";
      },
      def() {
        return "";
      },
    },
  });

  // A slot alone on its line becomes a marker paragraph (replaced after parsing); a slot inside a
  // sentence or list is dropped.
  let misplacedSlots = 0;
  const prepared = String(markdown ?? "")
    .replace(/\r\n/g, "\n")
    .replace(SLOT_LINE, (_, kind: string, n: string) => `\n\nXXSLOT${kind.toUpperCase()}${n}XX\n\n`)
    .replace(SLOT_TOKEN, () => {
      misplacedSlots += 1;
      return "";
    });

  let html = marked.parse(prepared) as string;

  const placed = { PHOTO: new Set<number>(), IMAGE: new Set<number>() };
  const missingSlots: string[] = [];
  html = html.replace(SLOT_MARKER, (_, kind: "PHOTO" | "IMAGE", n: string) => {
    const slot = Number(n);
    const photo = (kind === "PHOTO" ? photos : images).get(slot);
    if (!photo || placed[kind].has(slot)) {
      missingSlots.push(`${kind.toLowerCase()}:${slot}`);
      return "";
    }
    placed[kind].add(slot);
    return photoHtml(photo);
  });
  // A marker that ended up inside other markup (it can't, but be sure).
  html = html.replace(/XXSLOT(?:PHOTO|IMAGE)\d+XX/g, "");
  html = html.replace(/<p>\s*<\/p>/g, "");
  if (coverCreditHtml) html += `<p><em>${coverCreditHtml}</em></p>`;

  return {
    html: html.replace(/\n{2,}/g, "\n").trim(),
    removedLinks,
    internalLinks: [...internalLinks],
    externalLinks: [...externalLinks],
    photoSlots: [...placed.PHOTO],
    imageSlots: [...placed.IMAGE],
    missingSlots,
    misplacedSlots,
    stripped: [...stripped],
  };
}

/** The ## and ### headings of rendered HTML, as text. */
export function articleHeadings(html: string): Array<{ level: 2 | 3; text: string }> {
  return [...String(html).matchAll(/<(h[23])\b[^>]*>([\s\S]*?)<\/\1>/gi)].map((m) => ({
    level: m[1].toLowerCase() === "h2" ? 2 : 3,
    text: htmlToText(m[2]),
  }));
}

/** Full standalone page for checking a post before (or after) it goes live. */
export function previewDocument(post: {
  title: string;
  slug: string;
  category?: string | null;
  excerpt?: string | null;
  tags?: string[] | null;
  is_published?: boolean | null;
  published_at?: string | null;
  featured_image_url?: string | null;
  content: string;
  primary_keyword?: string | null;
}): string {
  const hero = post.featured_image_url
    ? `<img class="hero" src="${escapeHtml(post.featured_image_url)}" alt="${escapeHtml(post.title)}" />`
    : `<p class="note">No featured image</p>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(post.title)}</title>
<style>
  body { font: 17px/1.65 Georgia, serif; color: #2b2320; max-width: 760px; margin: 2rem auto; padding: 0 16px; }
  .meta { font: 13px/1.5 system-ui, sans-serif; background: #f6f1ea; padding: 12px 14px; border-radius: 8px; }
  .meta b { display: inline-block; min-width: 110px; }
  .hero { width: 100%; aspect-ratio: 16/9; object-fit: cover; border-radius: 14px; margin: 1.5rem 0; }
  article img { max-width: 100%; height: auto; border-radius: 12px; }
  article a { color: #b3261e; }
  ol { list-style: decimal; } ul { list-style: disc; }
  .note { color: #888; font-style: italic; }
</style>
</head>
<body>
<div class="meta">
  <div><b>Slug</b> /news/${escapeHtml(post.slug)}</div>
  <div><b>Category</b> ${escapeHtml(post.category)}</div>
  <div><b>Keyword</b> ${escapeHtml(post.primary_keyword ?? "")}</div>
  <div><b>Excerpt</b> ${escapeHtml(post.excerpt)} <i>(${String(post.excerpt ?? "").length} chars)</i></div>
  <div><b>Tags</b> ${escapeHtml((post.tags ?? []).join(", "))}</div>
  <div><b>Published</b> ${post.is_published ? "yes" : "no (draft)"} · ${escapeHtml(post.published_at)}</div>
  <div><b>Words</b> ${wordCount(post.content)}</div>
</div>
<h1>${escapeHtml(post.title)}</h1>
<p><i>${escapeHtml(post.excerpt)}</i></p>
${hero}
<article>
${post.content}
</article>
</body>
</html>
`;
}
