/**
 * The site pages a blog post may link: static pages, live menu and catering items, menu categories,
 * store pages and published posts. A path counts only if the database or the live sitemap knows it,
 * so a link to a page that does not exist is caught before a post is saved.
 *
 * Pure: the caller loads the rows (the generator with the service role, the admin with its session).
 */

import { normaliseLink } from "./article.ts";

export type InternalPageKind = "static" | "menu" | "catering" | "category" | "store" | "post" | "page";
export type InternalPage = { path: string; label: string; kind: InternalPageKind };

export const STATIC_PAGES: Array<[string, string]> = [
  ["/menu", "Full menu: order online for pickup or delivery"],
  ["/catering", "Catering: office lunches, party platters, bánh mì and rice paper roll boxes"],
  ["/wholesale", "Wholesale for cafés, restaurants and retailers"],
  ["/stores", "All store locations"],
  ["/promotions", "Lunch deals and meal deals"],
  ["/nutrition", "Nutrition and allergen information"],
  ["/faq", "Frequently asked questions"],
  ["/get-the-app", "The Saigon Express app"],
  ["/our-story", "Our story"],
  ["/franchise", "Franchise opportunities"],
  ["/contact", "Contact us"],
  ["/news", "All news and articles"],
  ["/", "Home page"],
];

export type PageProduct = {
  id: number | string;
  slug?: string | null;
  name: string;
  product_type: string;
};

/** The catalogue kind and the page of a product (wholesale products have no page of their own). */
export function productPage(product: PageProduct): { kind: "menu" | "catering" | "wholesale"; path: string } | null {
  if (product.product_type === "alacarte") {
    return { kind: "menu", path: `/menu/${encodeURIComponent(product.slug?.trim() || String(product.id))}` };
  }
  if (product.product_type === "catering") {
    return { kind: "catering", path: `/catering/${encodeURIComponent(product.slug?.trim() || String(product.id))}` };
  }
  if (product.product_type === "wholesale") return { kind: "wholesale", path: "/wholesale" };
  return null;
}

const titleWords = (text: string) => text.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export function buildInternalPages({
  products = [],
  posts = [],
  targetPages = [],
  sitemapPaths = [],
}: {
  /** Published, available products. */
  products?: PageProduct[];
  /** Published posts. */
  posts?: Array<{ slug: string; title: string }>;
  /** target_page values from the keyword list (store pages and menu categories). */
  targetPages?: string[];
  /** English paths from the live sitemap.xml. */
  sitemapPaths?: string[];
}): InternalPage[] {
  const pages = new Map<string, InternalPage>();
  const add = (path: string, label: string, kind: InternalPageKind) => {
    const key = normaliseLink(path) || "/";
    if (!pages.has(key)) pages.set(key, { path: key, label, kind });
  };
  for (const [path, label] of STATIC_PAGES) add(path, label, "static");

  const stores = new Set([
    ...sitemapPaths.filter((p) => /^\/stores\/[^/]+$/.test(p)),
    // Keyword pages count only when the sitemap was not read.
    ...(sitemapPaths.length ? [] : targetPages.filter((p) => /^\/stores\/[^/?#]+$/.test(p))),
  ]);
  for (const path of [...stores].sort()) {
    add(path, `Store page: ${titleWords(decodeURIComponent(path.slice("/stores/".length)))}`, "store");
  }
  for (const path of [...new Set(targetPages.filter((p) => p.startsWith("/menu?category=")))].sort()) {
    const name = decodeURIComponent(path.slice("/menu?category=".length).replace(/\+/g, " ")).replace(/-/g, " ");
    add(path, `Menu category: ${name}`, "category");
  }
  for (const product of products) {
    const page = productPage(product);
    if (page?.kind === "menu") add(page.path, `Menu item: ${product.name}`, "menu");
    if (page?.kind === "catering") add(page.path, `Catering item: ${product.name}`, "catering");
  }
  for (const post of posts) add(`/news/${post.slug}`, `Article: ${post.title}`, "post");
  for (const path of sitemapPaths) add(path, `Page: ${path}`, "page");
  return [...pages.values()];
}

/** The normalised paths, for renderArticle's allowedInternal. */
export function internalPathSet(pages: InternalPage[]): Set<string> {
  return new Set(pages.map((p) => normaliseLink(p.path) || "/"));
}

const words = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 2);

/**
 * The pages most related to a post's subject, for a smaller prompt: every static page, then pages
 * sharing words with the subject, best first.
 */
export function relevantPages(pages: InternalPage[], subject: string, limit = 40): InternalPage[] {
  const wanted = new Set(words(subject).map((w) => w.replace(/s$/, "")));
  const scored = pages
    .filter((p) => p.kind !== "static")
    .map((page) => ({
      page,
      score: words(`${page.label} ${page.path}`).filter((w) => wanted.has(w.replace(/s$/, ""))).length,
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.page.path.localeCompare(b.page.path));
  const statics = pages.filter((p) => p.kind === "static");
  // A few store pages and catering items are always useful for a call to action.
  const fillers = pages.filter((p) => p.kind === "store").slice(0, 6);
  const out = new Map<string, InternalPage>();
  for (const page of [...statics, ...scored.map((s) => s.page), ...fillers]) {
    if (out.size >= limit) break;
    out.set(page.path, page);
  }
  return [...out.values()];
}

/** Pages whose path or label contains every word of the query. */
export function searchInternalPages(pages: InternalPage[], query: string, limit = 50): InternalPage[] {
  const terms = words(query);
  if (!terms.length) return pages.slice(0, limit);
  return pages
    .filter((page) => {
      const text = words(`${page.label} ${page.path}`).join(" ");
      return terms.every((t) => text.includes(t));
    })
    .slice(0, limit);
}

export function pageLine(page: InternalPage): string {
  return `${page.path}  ${page.label}`;
}
