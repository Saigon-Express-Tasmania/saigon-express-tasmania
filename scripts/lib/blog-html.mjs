/**
 * Markdown → article HTML for generated blog posts.
 *
 * `blog_posts.content` is rendered with dangerouslySetInnerHTML (src/views/NewsItem.tsx),
 * so everything the model writes goes through an allowlist sanitizer here. The markup
 * kept is the set the article styles cover and that the admin's Quill editor keeps:
 * p, h2, h3, ul, ol, li, strong, em, a, img.
 */

import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

const PHOTO_TOKEN = /\{\{\s*photo\s*:\s*(\d+)\s*\}\}/gi;

/** "Bánh Mì" / "Chef's Suggestions" → "banh-mi" / "chef-s-suggestions" (same as src/lib/seo-metadata.ts). */
export function seoSlug(value) {
  return String(value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** Absolute links to other sites open in a new tab; links to our own pages stay relative. */
function isExternal(href, siteHost) {
  if (!/^https?:\/\//i.test(href)) return false;
  try {
    const host = new URL(href).hostname.replace(/^www\./, "");
    return !siteHost || host !== siteHost.replace(/^www\./, "");
  } catch {
    return true;
  }
}

/**
 * @param {string} markdown  Article body. `{{photo:N}}` on its own line marks where photo N goes.
 * @param {object} options
 * @param {Map<number, {src: string, alt: string, creditHtml: string, width?: number, height?: number}>} options.photos
 * @param {string} [options.coverCreditHtml]  Credit line for the featured image, appended at the end.
 * @param {string} [options.siteHost]  e.g. "saigonexpress.com.au"; absolute links to it are made relative.
 */
export function markdownToArticleHtml(
  markdown,
  { photos = new Map(), coverCreditHtml = "", siteHost = "", allowedLinks = {}, removedLinks = [] } = {},
) {
  const usedSlots = new Set();
  // A token on its own line becomes a marker paragraph that marked leaves alone (replaced after
  // parsing); a token the model put inside a sentence is dropped.
  const prepared = String(markdown ?? "")
    .replace(/\r\n/g, "\n")
    .replace(/^[ \t]*\{\{\s*photo\s*:\s*(\d+)\s*\}\}[ \t]*$/gim, (_, n) => `\n\nPHOTOSLOT${n}ENDSLOT\n\n`)
    .replace(PHOTO_TOKEN, "");

  let html = marked.parse(prepared, { async: false, gfm: true, breaks: false });

  html = html.replace(/<p>\s*PHOTOSLOT(\d+)ENDSLOT\s*<\/p>/g, (_, n) => {
    const slot = Number(n);
    const photo = photos.get(slot);
    if (!photo || usedSlots.has(slot)) return "";
    usedSlots.add(slot);
    const credit = photo.creditHtml ? `<p><em>${photo.creditHtml}</em></p>` : "";
    // width/height let the browser keep the photo's space before it loads (no layout shift, better CLS).
    const size =
      photo.width > 0 && photo.height > 0 ? ` width="${Math.round(photo.width)}" height="${Math.round(photo.height)}"` : "";
    return `<p><img src="${escapeHtml(photo.src)}" alt="${escapeHtml(photo.alt)}"${size} loading="lazy" /></p>${credit}`;
  });
  html = html.replace(/PHOTOSLOT\d+ENDSLOT/g, "");

  // Photo credits link to the photographer and the library (or, for our own photos, the product's page):
  // keep those even when links are restricted.
  const creditLinks = new Set(
    [...photos.values()].map((p) => p.creditHtml).concat(coverCreditHtml)
      .flatMap((h) => [...String(h ?? "").matchAll(/href="([^"]+)"/g)].map((m) => normaliseLink(m[1].replace(/&amp;/g, "&")))),
  );
  const external = allowedLinks.external ? new Set([...allowedLinks.external, ...creditLinks]) : undefined;
  const internal = allowedLinks.internal ? new Set([...allowedLinks.internal, ...creditLinks]) : undefined;

  if (coverCreditHtml) html += `<p><em>${coverCreditHtml}</em></p>`;

  return sanitizeArticleHtml(html, { siteHost, allowedLinks: { internal, external }, removedLinks });
}

/** Comparable form of a link: no trailing slash or #fragment; host lowercased. */
export function normaliseLink(href) {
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

/**
 * @param {object} [options]
 * @param {string} [options.siteHost]
 * @param {{internal?: Set<string>, external?: Set<string>}} [options.allowedLinks]  Normalised links
 *   (see normaliseLink) the article may use. A link outside these sets is removed and its text kept,
 *   so an invented page or source can't slip through. Omit a set to allow anything of that kind.
 * @param {string[]} [options.removedLinks]  Filled with the links that were removed.
 */
export function sanitizeArticleHtml(html, { siteHost = "", allowedLinks = {}, removedLinks = [] } = {}) {
  const cleaned = sanitizeHtml(html, {
    allowedTags: ["p", "h2", "h3", "ul", "ol", "li", "strong", "em", "a", "img", "br"],
    allowedAttributes: {
      a: ["href", "target", "rel"],
      img: ["src", "alt", "width", "height", "loading"],
    },
    allowedSchemes: ["https", "http", "mailto"],
    allowedSchemesByTag: { img: ["https"] },
    allowProtocolRelative: false,
    transformTags: {
      // The page renders the title as the only H1.
      h1: "h2",
      h4: "h3",
      h5: "h3",
      h6: "h3",
      b: "strong",
      i: "em",
      // Always returns an <a>: renaming a tag here confuses sanitize-html's closing tags,
      // so links that aren't allowed are unwrapped in a second pass below.
      a: (tagName, attribs) => {
        let href = String(attribs.href ?? "").trim();
        if (siteHost && /^https?:\/\//i.test(href)) {
          try {
            const url = new URL(href);
            if (url.hostname.replace(/^www\./, "") === siteHost.replace(/^www\./, "")) {
              href = `${url.pathname}${url.search}${url.hash}` || "/";
            }
          } catch {
            // leave as is; the scheme allowlist still applies
          }
        }
        if (href.startsWith("/")) href = normaliseLink(href) || "/";
        const next = { href };
        if (isExternal(href, siteHost)) {
          next.target = "_blank";
          next.rel = "noopener noreferrer";
        }
        return { tagName, attribs: next };
      },
    },
    exclusiveFilter: (frame) =>
      // Empty paragraphs and headings left behind by removed markup.
      ["p", "h2", "h3", "li"].includes(frame.tag) && !frame.text.trim() && !frame.mediaChildren?.length,
  });

  // Unwrap links that are disallowed (bad scheme → no href) or outside the allowed sets.
  const filtered = cleaned.replace(/<a(?:\s+href="([^"]*)")?[^>]*>([\s\S]*?)<\/a>/g, (whole, rawHref, text) => {
    const href = String(rawHref ?? "").replace(/&amp;/g, "&");
    if (!href) {
      removedLinks.push("(unsafe link)");
      return text;
    }
    if (/^mailto:/i.test(href)) return whole;
    const allowed = isExternal(href, siteHost) ? allowedLinks.external : allowedLinks.internal;
    if (allowed && !allowed.has(normaliseLink(href))) {
      removedLinks.push(href);
      return text;
    }
    return whole;
  });

  return filtered.replace(/\n{2,}/g, "\n").trim();
}

export function htmlToText(html) {
  return String(html ?? "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(html) {
  const text = htmlToText(html);
  return text ? text.split(" ").length : 0;
}

/** Full standalone page for checking a post before (or after) it goes live. */
export function previewDocument(post) {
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
