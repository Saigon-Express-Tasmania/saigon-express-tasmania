/**
 * Turning the model's article into a checked post: resolving the chosen photos, rendering the
 * markdown with the site's strict renderer, and running the SEO checks. Shared by the read tools
 * (which check stored posts) and the write tools (which check drafts before proposing them).
 */
import { photoPlaceholder, type PostPhoto } from '../../blog-apply';
import { lookupStockPhotos } from '../../seo-api';
import {
  renderArticle,
  type ArticlePhoto,
  type RenderResult,
} from '../../../../../../supabase/functions/_shared/blog/article.ts';
import { checkArticle, type CheckReport, type PostType } from '../../../../../../supabase/functions/_shared/blog/checks.ts';
import { internalPathSet } from '../../../../../../supabase/functions/_shared/blog/internal-pages.ts';
import {
  PROVIDER_LABEL,
  catalogueCandidate,
  photoCreditHtml,
  type PhotoCandidate,
} from '../../../../../../supabase/functions/_shared/seo/stock-photos.ts';
import { ToolInputError, imageSize, type SiteContext } from './data';
import { htmlToMarkdown, type ParsedPost } from './html-to-markdown';

/** Stock photos are stored at most this wide (the command-line generator does the same). */
const STORED_WIDTH = 1600;

export type PhotoChoice = { role: 'cover' | 'inline'; slot?: number; photo: string; alt: string };

/** Looks each chosen photo up again by its key (our catalogue, or the stock library). */
export async function resolvePhotos(
  choices: PhotoChoice[],
  site: SiteContext,
  signal?: AbortSignal,
): Promise<Map<string, PhotoCandidate>> {
  const keys = [...new Set(choices.map((choice) => choice.photo.trim()))];
  const found = new Map<string, PhotoCandidate>();
  const missing: string[] = [];

  const catalogueKeys = keys.filter((key) => key.startsWith('catalogue:'));
  await Promise.all(
    catalogueKeys.map(async (key) => {
      const entry = site.catalogue.find((item) => item.id === key.slice('catalogue:'.length));
      if (!entry) {
        missing.push(key);
        return;
      }
      const size = (await imageSize(entry.imageUrl)) ?? { width: 1200, height: 1200 };
      found.set(key, catalogueCandidate(entry, size, entry.thumbUrl));
    }),
  );

  const stockKeys = keys.filter((key) => !key.startsWith('catalogue:'));
  if (stockKeys.length) {
    const { photos, missing: notFound } = await lookupStockPhotos(stockKeys, signal);
    for (const photo of photos) found.set(photo.key, photo);
    missing.push(...notFound);
  }
  if (missing.length) {
    throw new ToolInputError(
      `These photo keys were not found: ${missing.join(', ')}. Use keys from search_photos or search_catalogue_photos in this chat.`,
    );
  }
  return found;
}

function storedSize(photo: PhotoCandidate): { width: number; height: number } {
  if (photo.provider === 'catalogue' || !photo.width) return { width: photo.width, height: photo.height };
  const width = Math.min(STORED_WIDTH, photo.width);
  return { width, height: Math.round((photo.height * width) / photo.width) };
}

function creditText(photo: PhotoCandidate): string {
  if (photo.provider === 'catalogue') return `our photo of ${photo.title ?? photo.description}`;
  return `${photo.creator} on ${PROVIDER_LABEL[photo.provider]} (${photo.licence})`;
}

export type PhotoPlan = {
  /** For renderArticle: new photos by slot, pointing at their placeholders. */
  photos: Map<number, ArticlePhoto>;
  cover: PhotoCandidate | null;
  coverCreditHtml: string;
  /** For the proposal (blog-apply.ts). */
  drafts: PostPhoto[];
};

export function planPhotos(choices: PhotoChoice[], found: Map<string, PhotoCandidate>): PhotoPlan {
  const photos = new Map<number, ArticlePhoto>();
  const drafts: PostPhoto[] = [];
  let cover: PhotoCandidate | null = null;
  let coverCreditHtml = '';
  for (const choice of choices) {
    const photo = found.get(choice.photo.trim());
    if (!photo) continue;
    const size = storedSize(photo);
    drafts.push({
      key: photo.key,
      role: choice.role,
      ...(choice.slot != null ? { slot: choice.slot } : {}),
      alt: choice.alt.trim(),
      previewUrl: photo.thumbUrl,
      ...(photo.provider === 'catalogue' ? { url: photo.sourceUrl } : {}),
      width: size.width,
      height: size.height,
      credit: creditText(photo),
    });
    if (choice.role === 'cover') {
      cover = photo;
      coverCreditHtml = photoCreditHtml(photo, 'Cover photo');
    } else if (choice.slot != null) {
      photos.set(choice.slot, {
        src: photoPlaceholder(photo.key),
        alt: choice.alt.trim(),
        creditHtml: photoCreditHtml(photo, 'Photo'),
        ...size,
      });
    }
  }
  return { photos, cover, coverCreditHtml, drafts };
}

export function postTypeFor(category: string, stored?: string | null): PostType {
  if (stored === 'seo' || stored === 'recipe' || stored === 'news' || stored === 'guide') return stored;
  if (category === 'RECIPES') return 'recipe';
  if (category === 'FOOD NEWS') return 'news';
  return 'guide';
}

export type CheckedArticle = { render: RenderResult; report: CheckReport };

export function renderAndCheck(input: {
  markdown: string;
  site: SiteContext;
  title: string;
  excerpt: string;
  category: string;
  tags: string[];
  primaryKeyword: string;
  postType: PostType;
  photos?: Map<number, ArticlePhoto>;
  images?: Map<number, ArticlePhoto>;
  coverCreditHtml?: string;
  /** Other sites' pages the post may link; null allows any (stored posts). */
  allowedExternal: Set<string> | null;
  hasCover: boolean;
  alts?: string[];
  photoSlotsGiven?: number[];
}): CheckedArticle {
  const render = renderArticle(input.markdown, {
    photos: input.photos,
    images: input.images,
    coverCreditHtml: input.coverCreditHtml,
    siteHost: input.site.siteHost,
    allowedInternal: internalPathSet(input.site.pages),
    allowedExternal: input.allowedExternal,
  });
  const report = checkArticle({
    title: input.title,
    excerpt: input.excerpt,
    category: input.category,
    tags: input.tags,
    primaryKeyword: input.primaryKeyword,
    postType: input.postType,
    markdown: input.markdown,
    render,
    photoSlotsGiven: input.photoSlotsGiven,
    hasCover: input.hasCover,
    alts: input.alts,
  });
  return { render, report };
}

/** A stored post, parsed and checked as it is. */
export function checkStoredPost(
  post: {
    title: string;
    excerpt: string | null;
    content: string;
    category: string;
    tags: string[] | null;
    primary_keyword: string | null;
    featured_image_url: string | null;
  },
  site: SiteContext,
  options: { generatedKeyword?: string | null; generatedType?: string | null } = {},
): CheckedArticle & { parsed: ParsedPost } {
  const parsed = htmlToMarkdown(post.content ?? '');
  const checked = renderAndCheck({
    markdown: parsed.markdown,
    site,
    title: post.title,
    excerpt: post.excerpt ?? '',
    category: post.category,
    tags: post.tags ?? [],
    primaryKeyword: post.primary_keyword || options.generatedKeyword || '',
    postType: postTypeFor(post.category, options.generatedType),
    images: parsed.images,
    coverCreditHtml: parsed.coverCreditHtml,
    allowedExternal: null,
    hasCover: !!post.featured_image_url,
  });
  return { ...checked, parsed };
}

export function formatReport(report: CheckReport): string {
  const lines = [`${report.wordCount} words.`];
  if (report.errors.length) lines.push('Errors:', ...report.errors.map((e) => `- ${e}`));
  if (report.warnings.length) lines.push('Warnings:', ...report.warnings.map((w) => `- ${w}`));
  if (!report.errors.length && !report.warnings.length) lines.push('All checks pass.');
  return lines.join('\n');
}
