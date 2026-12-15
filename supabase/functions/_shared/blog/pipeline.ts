/**
 * How a blog post is put together, apart from the Claude calls (writer.ts): which type and keyword come
 * next, the pages and photos offered to the writer, the HTML, the checks and the row that is saved.
 *
 * Shared by the command line (scripts/generate-blog-post.mjs) and the automation Edge Function. The
 * caller loads the rows and stores the photos. Runtime-neutral (Deno, Node), erasable TypeScript only.
 */

import {
  type BlogCandidate,
  candidateLine,
  keywordsCompete,
  keywordTokens,
  type KeywordRow,
  normalizeKeyword,
  rankBlogCandidates,
  type TrendItem,
  trendLine,
  trimTrends,
} from "../seo/keywords.ts";
import { hobartDate } from "../seo/season.ts";
import {
  type CatalogueEntry,
  catalogueIndex,
  describeCandidate,
  type PhotoCandidate,
  photoCreditHtml,
  smallImageUrl,
} from "../seo/stock-photos.ts";
import {
  type ArticlePhoto,
  cleanTags,
  cutExcerpt,
  normaliseLink,
  renderArticle,
  type RenderResult,
  uniqueSlug,
} from "./article.ts";
import { checkArticle, type CheckReport } from "./checks.ts";
import { buildInternalPages, type InternalPage, internalPathSet, relevantPages } from "./internal-pages.ts";
import { type Article, estimateCostUsd, type ImageBlock, type Plan, type Research, type ShownPhotos, type Usage, type WrittenType } from "./writer.ts";

/** The order the types take turns in. */
export const TYPES: WrittenType[] = ["seo", "recipe", "news"];
/** Photos shown to the writer per stock photo brief, and our own product photos per post. */
export const STOCK_PER_BRIEF = 8;
export const CATALOGUE_PICKS = 5;
const CANDIDATES_SHOWN = 25;

// ---------------------------------------------------------------------------
// Context: what the site has now
// ---------------------------------------------------------------------------

export type BlogPostRow = {
  id: number;
  slug: string;
  title: string;
  category: string;
  tags: string[] | null;
  is_published: boolean;
  published_at: string | null;
  created_at: string;
  primary_keyword: string | null;
  // deno-lint-ignore no-explicit-any
  reference: any;
};
/** The blog_posts columns the context needs, newest first. */
export const BLOG_POST_COLUMNS =
  "id, slug, title, category, tags, is_published, published_at, created_at, primary_keyword, reference";

export type BlogProductRow = {
  id: number;
  slug: string | null;
  name: string;
  product_type: string;
  category: string | null;
  description: string | null;
  image_urls: unknown;
  image_url: string | null;
};
export const BLOG_PRODUCT_COLUMNS = "id, slug, name, product_type, category, description, image_urls, image_url";
export const BLOG_PRODUCT_TYPES = ["alacarte", "catering", "wholesale"];

export type BlogContext = {
  posts: BlogPostRow[];
  siteUrl: string;
  siteHost: string;
  keywords: KeywordRow[];
  /** Normalised keyword -> the post that targets it. */
  used: Map<string, BlogPostRow>;
  pages: InternalPage[];
  internalPaths: Set<string>;
  catalogue: CatalogueEntry[];
  /** Product id -> a smaller photo to look at. */
  catalogueThumbs: Map<string, string>;
  trends: { generatedAt: string | null; items: TrendItem[] };
};

export const isLive = (post: Pick<BlogPostRow, "is_published" | "published_at">, now = new Date()) =>
  post.is_published && (!post.published_at || new Date(post.published_at).getTime() <= now.getTime());

/** The keyword a post targets: its primary_keyword, else the one it was generated for. */
export const postKeyword = (post: Pick<BlogPostRow, "primary_keyword" | "reference">): string =>
  post.primary_keyword || post.reference?.generated?.keyword || "";

/** The site_url setting (any case), or undefined. */
export function siteUrlSetting(settings: Array<{ key: string; value: string | null }>): string | undefined {
  return settings.find((r) => String(r.key).trim().toLowerCase() === "site_url")?.value || undefined;
}

export function buildBlogContext({ posts, products, keywords, siteUrl, sitemapPaths, trends }: {
  posts: BlogPostRow[];
  /** Published, available products of BLOG_PRODUCT_TYPES. */
  products: BlogProductRow[];
  keywords: KeywordRow[];
  siteUrl: string;
  /** English paths of the live sitemap; empty when it could not be read. */
  sitemapPaths: string[];
  /** The latest trend run, untrimmed. */
  trends: { generated_at?: string | null; items: TrendItem[] } | null;
}): BlogContext {
  // Pages a post may link: only those the live sitemap or the database knows.
  const pages = buildInternalPages({
    products,
    posts: posts.filter((p) => isLive(p)),
    targetPages: keywords.filter((r) => r.language === "en").map((r) => r.target_page),
    sitemapPaths,
  });

  // Product photos (wholesale products have no page of their own).
  const kinds: Record<string, string> = { alacarte: "menu", catering: "catering", wholesale: "wholesale" };
  const thumbs = new Map<string, string>();
  const catalogue = catalogueIndex(
    products.map((p) => {
      const kind = kinds[p.product_type];
      const path = kind === "menu" || kind === "catering"
        ? `/${kind}/${encodeURIComponent(p.slug?.trim() || String(p.id))}`
        : "/wholesale";
      const thumb = smallImageUrl(p.image_urls, p.image_url);
      if (thumb) thumbs.set(String(p.id), thumb);
      return {
        id: p.id,
        kind,
        name: p.name,
        category: p.category,
        description: p.description,
        imageUrls: p.image_urls,
        imageUrl: p.image_url,
        path,
      };
    }),
  );

  const used = new Map<string, BlogPostRow>();
  for (const post of posts) {
    const keyword = normalizeKeyword(postKeyword(post));
    if (keyword && !used.has(keyword)) used.set(keyword, post);
  }

  return {
    posts,
    siteUrl,
    siteHost: new URL(siteUrl).hostname.replace(/^www\./, ""),
    keywords,
    used,
    pages,
    internalPaths: internalPathSet(pages),
    catalogue,
    catalogueThumbs: thumbs,
    trends: trends?.items?.length
      ? { generatedAt: trends.generated_at ?? null, items: trimTrends(trends.items, 12) }
      : { generatedAt: null, items: [] },
  };
}

export const generatedPosts = (ctx: Pick<BlogContext, "posts">) => ctx.posts.filter((p) => p.reference?.generated);

// ---------------------------------------------------------------------------
// Type and keyword
// ---------------------------------------------------------------------------

/** The type after `last` in the rotation. */
export function typeAfter(last: string | undefined, types: WrittenType[] = TYPES): WrittenType {
  // Step through the full order, so that "seo" is followed by "news" when recipes are switched off.
  const start = TYPES.indexOf(last as WrittenType);
  for (let i = 1; i <= TYPES.length; i++) {
    const type = TYPES[(start + i) % TYPES.length];
    if (types.includes(type)) return type;
  }
  return TYPES[0];
}

export function nextAutoType(ctx: BlogContext): WrittenType {
  return typeAfter(generatedPosts(ctx)[0]?.reference.generated.type);
}

/** nextAutoType, skipping "seo" when no keyword article is left for this month. */
export function pickAutoType(ctx: BlogContext, now: Date): WrittenType {
  const type = nextAutoType(ctx);
  return type === "seo" && !blogCandidates(ctx, "seo", now).length ? "recipe" : type;
}

export function findKeywordRow(ctx: Pick<BlogContext, "keywords">, keyword: string): KeywordRow | null {
  const k = normalizeKeyword(keyword);
  return k ? (ctx.keywords.find((r) => r.language === "en" && r.normalized === k) ?? null) : null;
}

/** Unused, active blog keywords for a post type, best first (rankBlogCandidates, Hobart month). */
export function blogCandidates(
  ctx: Pick<BlogContext, "keywords" | "used">,
  kind: "seo" | "recipe",
  now: Date,
  { includeOutOfSeason = false } = {},
): BlogCandidate[] {
  return rankBlogCandidates(ctx.keywords, {
    kind,
    month: hobartDate(now).month,
    used: new Set(ctx.used.keys()),
    includeOutOfSeason,
  });
}

/** Other keywords in the same categories as the candidates, as secondary-keyword ideas. */
function relatedKeywordLines(ctx: BlogContext, candidates: KeywordRow[]): string[] {
  const categories = [...new Set(candidates.map((c) => c.category))];
  return categories
    .map((category) => {
      const words = ctx.keywords
        .filter((r) => r.language === "en" && r.status === "active" && r.category === category && r.target_page !== "/news")
        .slice(0, 15)
        .map((r) => r.keyword);
      return words.length ? `${category}: ${words.join(", ")}` : "";
    })
    .filter(Boolean);
}

/** What the planner is given (the research notes and usage are added by the caller). */
export function planInput(
  ctx: BlogContext,
  { type, now, keyword = "", topic = "" }: { type: WrittenType; now: Date; keyword?: string; topic?: string },
) {
  const candidates = type !== "news" && !keyword ? blogCandidates(ctx, type, now).slice(0, CANDIDATES_SHOWN) : [];
  const subject = [keyword, topic, ...candidates.slice(0, 10).map((c) => c.keyword)].join(" ");
  return {
    candidates,
    input: {
      type,
      now,
      keyword,
      topic,
      candidateLines: candidates.map(candidateLine),
      relatedKeywords: type === "seo"
        ? relatedKeywordLines(ctx, candidates.length ? candidates : blogCandidates(ctx, "seo", now))
        : [],
      trendLines: type === "recipe" ? [] : ctx.trends.items.map(trendLine),
      existingPosts: ctx.posts,
      links: relevantPages(ctx.pages, subject, 40),
    },
  };
}

/**
 * The plan's keyword against the posts we have. One keyword per post: a keyword another post targets
 * would compete with it in Google. `taken` is an error unless a person asked for that keyword.
 */
export function checkPlanKeyword(
  ctx: BlogContext,
  plan: Plan,
  candidates: BlogCandidate[],
): { row: KeywordRow | null; taken: BlogPostRow | null; warnings: string[] } {
  const warnings: string[] = [];
  const wanted = normalizeKeyword(plan.primary_keyword);
  if (candidates.length && !candidates.some((c) => c.normalized === wanted)) {
    warnings.push(`"${plan.primary_keyword}" isn't one of the candidate keywords; continuing.`);
  }
  const taken = ctx.used.get(wanted) ?? null;
  if (taken) {
    warnings.push(`/news/${taken.slug} already targets "${plan.primary_keyword}": the two posts will compete in Google.`);
  }
  for (const p of ctx.posts) {
    if (p !== taken && postKeyword(p) && keywordsCompete(plan.primary_keyword, postKeyword(p))) {
      warnings.push(`Close to /news/${p.slug} ("${postKeyword(p)}"): make sure the angle differs.`);
    }
  }
  return { row: findKeywordRow(ctx, plan.primary_keyword), taken, warnings };
}

/** The pages offered to the writer: those related to the plan, and every page the plan links. */
export function writeLinks(ctx: BlogContext, plan: Plan): InternalPage[] {
  const pages = relevantPages(
    ctx.pages,
    [plan.primary_keyword, ...plan.secondary_keywords, plan.working_title, ...plan.outline].join(" "),
    40,
  );
  for (const p of plan.internal_links ?? []) {
    const known = ctx.pages.find((page) => page.path === normaliseLink(p));
    if (known && !pages.includes(known)) pages.push(known);
  }
  return pages;
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** Photos found for a post: per stock photo brief, then our own. */
export type PhotoGroup = { heading?: string; brief?: { query: string; shows: string }; candidates: PhotoCandidate[] };

/** Stock photos used by earlier posts. Our own photos may appear in several posts. */
export function usedPhotoKeys(ctx: Pick<BlogContext, "posts">): Set<string> {
  return new Set(
    generatedPosts(ctx).flatMap((p) => (p.reference.generated.photos ?? []).map((ph: { key: string }) => ph.key)),
  );
}

/** Up to `limit` candidates, taking one library at a time so that no library fills the list. */
export function interleave(candidates: PhotoCandidate[], limit: number): PhotoCandidate[] {
  const byProvider = new Map<string, PhotoCandidate[]>();
  for (const c of candidates) {
    if (!byProvider.has(c.provider)) byProvider.set(c.provider, []);
    byProvider.get(c.provider)!.push(c);
  }
  const lists = [...byProvider.values()];
  const out: PhotoCandidate[] = [];
  for (let i = 0; out.length < limit && lists.some((l) => l[i]); i++) {
    for (const list of lists) if (list[i] && out.length < limit) out.push(list[i]);
  }
  return out;
}

type PhotoSearch = (query: string) => Promise<{ candidates: PhotoCandidate[]; errors: string[] }>;

/** The stock libraries' photos for the plan's briefs (a brief with no results is tried again shorter). */
export async function stockPhotoGroups(
  briefs: Plan["photo_briefs"],
  search: PhotoSearch,
  { onError, onBrief }: { onError?: (message: string) => void; onBrief?: (query: string, found: number) => void } = {},
): Promise<PhotoGroup[]> {
  const seen = new Set<string>();
  const groups: PhotoGroup[] = [];
  for (const brief of briefs.slice(0, 3)) {
    let { candidates: found, errors } = await search(brief.query);
    if (!found.length && brief.query.split(/\s+/).length > 2) {
      ({ candidates: found, errors } = await search(brief.query.split(/\s+/).slice(0, 2).join(" ")));
    }
    for (const e of errors) onError?.(e);
    found = interleave(found.filter((c) => !seen.has(c.key)), STOCK_PER_BRIEF);
    for (const c of found) seen.add(c.key);
    groups.push({ brief, candidates: found });
    onBrief?.(brief.query, found.length);
  }
  return groups;
}

export const CATALOGUE_HEADING = "Our own product photos (Saigon Express catalogue):";

/** Our products whose name or category shares the most words with the post's subject. */
export function pickCatalogue(entries: CatalogueEntry[], plan: Plan, limit = CATALOGUE_PICKS): CatalogueEntry[] {
  const subject = [
    plan.primary_keyword,
    ...plan.secondary_keywords,
    ...plan.photo_briefs.map((b) => `${b.query} ${b.shows}`),
  ].join(" ");
  const wanted = new Set(keywordTokens(subject));
  if (!wanted.size) return [];
  return entries
    .map((entry) => ({
      entry,
      score: new Set(keywordTokens(`${entry.name} ${entry.category}`).filter((w) => wanted.has(w))).size,
    }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.entry);
}

/** The groups as the writer sees them: a line per photo and its thumbnail, when there is one. */
export function shownPhotos(groups: PhotoGroup[], images: Map<string, ImageBlock | null>): ShownPhotos[] {
  return groups.map((g) => ({
    ...(g.heading ? { heading: g.heading } : {}),
    ...(g.brief ? { brief: g.brief } : {}),
    candidates: g.candidates.map((c) => ({ key: c.key, line: describeCandidate(c), image: images.get(c.key) ?? null })),
  }));
}

export function candidatesByKey(groups: PhotoGroup[]): Map<string, PhotoCandidate> {
  return new Map(groups.flatMap((g) => g.candidates.map((c) => [c.key, c] as const)));
}

// ---------------------------------------------------------------------------
// Article, checks and the row to save
// ---------------------------------------------------------------------------

export type BuildOptions = {
  candidateMap: Map<string, PhotoCandidate>;
  ctx: Pick<BlogContext, "siteHost" | "internalPaths">;
  research: Research | null;
  primaryKeyword: string;
  type: WrittenType;
  /** Photo key -> stored URL. Without it (before the photos are stored) the previews are used. */
  urls?: Map<string, string> | null;
};

type InlineChoice = Article["inline_photos"][number] & { candidate: PhotoCandidate };

export type BuiltArticle = {
  cover: PhotoCandidate | null;
  inline: InlineChoice[];
  excerpt: string;
  tags: string[];
  render: RenderResult;
  report: CheckReport;
  notes: string[];
};

/** The article's photos, HTML and check report. */
export function buildArticle(
  article: Article,
  { candidateMap, ctx, research, primaryKeyword, type, urls = null }: BuildOptions,
): BuiltArticle {
  const notes: string[] = [];
  const cover = candidateMap.get(article.featured_photo) ?? null;
  if (article.featured_photo && !cover) notes.push(`Unknown cover photo key "${article.featured_photo}": no cover photo.`);
  const inline: InlineChoice[] = [];
  const seenSlots = new Set<number>();
  for (const choice of article.inline_photos ?? []) {
    const photo = candidateMap.get(choice.photo);
    if (!photo) {
      notes.push(`Unknown photo key "${choice.photo}" for slot ${choice.slot}.`);
      continue;
    }
    if (photo.key === cover?.key || seenSlots.has(choice.slot) || inline.length >= 2) continue;
    seenSlots.add(choice.slot);
    inline.push({ ...choice, candidate: photo });
  }

  const photos = new Map<number, ArticlePhoto>();
  for (const choice of inline) {
    const c = choice.candidate;
    // Every stored copy is at most 1600 px wide with the original's shape (the Unsplash link asks for w=1600).
    const width = Math.min(c.width, 1600);
    photos.set(choice.slot, {
      src: urls?.get(c.key) ?? c.thumbUrl ?? c.sourceUrl,
      alt: choice.alt,
      width,
      height: c.width > 0 ? Math.round((c.height * width) / c.width) : 0,
      creditHtml: photoCreditHtml(c),
    });
  }
  const excerpt = cutExcerpt(article.excerpt);
  const tags = cleanTags(article.tags);
  const render = renderArticle(article.content_markdown, {
    photos,
    coverCreditHtml: cover ? photoCreditHtml(cover, "Cover photo") : "",
    siteHost: ctx.siteHost,
    allowedInternal: ctx.internalPaths,
    allowedExternal: new Set((research?.sources ?? []).map((s) => normaliseLink(s.url))),
  });
  const report = checkArticle({
    title: article.title,
    excerpt,
    category: article.category,
    tags,
    primaryKeyword,
    postType: type,
    markdown: article.content_markdown,
    render,
    photoSlotsGiven: [...photos.keys()],
    hasCover: Boolean(cover),
    alts: inline.map((c) => c.alt),
  });
  return { cover, inline, excerpt, tags, render, report, notes };
}

export type UploadedFile = { path: string; publicUrl: string; fileName: string; uploadedAt: string };
export type StoredPhoto = { url: string; uploaded?: UploadedFile };

/**
 * Stores the chosen photos with `store` and builds the final HTML with their stored URLs. A photo
 * that fails is left out, not fatal.
 */
export async function storePhotos(
  article: Article,
  built: BuiltArticle,
  options: BuildOptions,
  store: (photo: PhotoCandidate) => Promise<StoredPhoto>,
  onWarning: (message: string) => void,
) {
  const uploaded: UploadedFile[] = [];
  const photos: Array<Record<string, unknown>> = [];
  const urls = new Map<string, string>();
  const keep = async (photo: PhotoCandidate, role: string, slot?: number) => {
    const result = await store(photo);
    urls.set(photo.key, result.url);
    if (result.uploaded) uploaded.push(result.uploaded);
    photos.push({ role, ...(slot ? { slot } : {}), key: photo.key, url: result.url, pageUrl: photo.pageUrl, creator: photo.creator, licence: photo.licence });
  };
  let cover = built.cover;
  if (cover) {
    try {
      await keep(cover, "cover");
    } catch (error) {
      onWarning(`Cover photo failed (${(error as Error).message}); continuing without it.`);
      cover = null;
    }
  }
  if (!cover) onWarning("No cover photo: the news cards will show the default image.");
  const inline: InlineChoice[] = [];
  for (const choice of built.inline) {
    try {
      await keep(choice.candidate, "inline", choice.slot);
      inline.push(choice);
    } catch (error) {
      onWarning(`Inline photo ${choice.candidate.key} failed (${(error as Error).message}); skipped.`);
    }
  }
  const final = buildArticle(
    {
      ...article,
      featured_photo: cover ? cover.key : "",
      inline_photos: inline.map(({ slot, photo, alt }) => ({ slot, photo, alt })),
    },
    { ...options, urls },
  );
  return { final, uploaded, photos, coverUrl: cover ? urls.get(cover.key)! : null };
}

/** The address the post gets: from its title, different from every other post's. */
export const postSlug = (ctx: Pick<BlogContext, "posts">, article: Article) =>
  uniqueSlug(article.title, ctx.posts.map((p) => p.slug));

/** The blog_posts row. A post that still fails the checks (`errors`) is always a draft. */
export function blogPostRow({ by, slug, type, plan, article, research, keywordRow, stored, errors, revised, usage, model, publishedAt, draft, extra = {} }: {
  /** What wrote it, for reference.generated.by. */
  by: string;
  slug: string;
  type: WrittenType;
  plan: Plan;
  article: Article;
  research: Research | null;
  keywordRow: KeywordRow | null;
  stored: Awaited<ReturnType<typeof storePhotos>>;
  errors: string[];
  revised: boolean;
  usage: Usage;
  model: string;
  publishedAt: Date;
  draft: boolean;
  extra?: Record<string, unknown>;
}) {
  const { final } = stored;
  const sources = [...(research?.sources ?? [])].sort((a, b) => Number(b.cited) - Number(a.cited)).slice(0, 20);
  return {
    slug,
    title: article.title.trim(),
    excerpt: final.excerpt,
    content: final.render.html,
    category: article.category,
    featured_image_url: stored.coverUrl,
    tags: final.tags,
    primary_keyword: plan.primary_keyword.trim(),
    published_at: publishedAt.toISOString(),
    is_published: !draft && !errors.length,
    reference: {
      uploaded: stored.uploaded,
      generated: {
        by,
        model,
        servedBy: usage.servedBy,
        type,
        keyword: plan.primary_keyword,
        keywordId: keywordRow?.id ?? null,
        secondaryKeywords: plan.secondary_keywords,
        angle: plan.angle,
        newsStoryUrl: plan.news_story_url || null,
        sources: sources.map(({ url, title, pageAge }) => ({ url, title, pageAge })),
        photos: stored.photos,
        wordCount: final.report.wordCount,
        internalLinks: final.render.internalLinks,
        removedLinks: final.render.removedLinks,
        checks: { errors, warnings: final.report.warnings },
        revised,
        usage,
        costUsd: estimateCostUsd(usage, model),
        generatedAt: new Date().toISOString(),
        ...extra,
      },
    },
  };
}

/** Ids of the related posts the writer chose: live ones only, at most 3. */
export function relatedPostIds(ctx: Pick<BlogContext, "posts">, article: Article, postId: number): number[] {
  const bySlug = new Map(ctx.posts.filter((p) => isLive(p)).map((p) => [p.slug, p.id]));
  return [...new Set(article.related_slugs ?? [])]
    .map((s) => bySlug.get(s))
    .filter((id): id is number => Boolean(id) && id !== postId)
    .slice(0, 3);
}
