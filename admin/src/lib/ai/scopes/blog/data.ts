/**
 * Data the Blog scope's tools share: posts, keywords, the pages a post may link, our product
 * photos and the SEO settings. Everything runs with the admin's own Supabase session (RLS).
 */
import { fetchSettingsByKeys } from '@/lib/settings';
import supabase from '@/lib/supabase/client';
import { base64ToBlob, canLoadImage, previewJpegBase64 } from '../../product-images';
import { getAiConfig, type AiConfig } from '../../api';
import { fetchStockPhoto, sitemapPages, type PhotoCandidate } from '../../seo-api';
import {
  buildInternalPages,
  productPage,
  type InternalPage,
} from '../../../../../../supabase/functions/_shared/blog/internal-pages.ts';
import { DEFAULT_SEO_CONFIG, type SeoConfig } from '../../../../../../supabase/functions/_shared/seo/config.ts';
import { normalizeKeyword, type KeywordRow } from '../../../../../../supabase/functions/_shared/seo/keywords.ts';
import {
  catalogueIndex,
  smallImageUrl,
  type CatalogueEntry,
} from '../../../../../../supabase/functions/_shared/seo/stock-photos.ts';
import { fetchAllRows } from '../menu/data';

export { ToolInputError } from '../menu/data';

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

export type PostStatus = 'published' | 'draft' | 'scheduled';

export type PostRow = {
  id: number;
  slug: string;
  title: string;
  excerpt: string | null;
  category: string;
  tags: string[] | null;
  is_published: boolean;
  published_at: string | null;
  created_at: string;
  updated_at: string;
  primary_keyword: string | null;
  featured_image_url: string | null;
  show_wholesale_cta: boolean;
  generated_keyword: string | null;
  generated_type: string | null;
  generated_photos: Array<{ key?: string }> | null;
};

const POST_LIST_SELECT = [
  'id, slug, title, excerpt, category, tags, is_published, published_at, created_at, updated_at',
  'primary_keyword, featured_image_url, show_wholesale_cta',
  'generated_keyword:reference->generated->>keyword',
  'generated_type:reference->generated->>type',
  'generated_photos:reference->generated->photos',
].join(', ');

export function postStatus(post: Pick<PostRow, 'is_published' | 'published_at'>, now = Date.now()): PostStatus {
  if (!post.is_published) return 'draft';
  if (post.published_at && Date.parse(post.published_at) > now) return 'scheduled';
  return 'published';
}

/** Every post (no body), newest first. */
export async function loadPosts(): Promise<PostRow[]> {
  const rows = await fetchAllRows<PostRow>((from, to) =>
    supabase
      .from('blog_posts')
      .select(POST_LIST_SELECT)
      .order('published_at', { ascending: false, nullsFirst: true })
      .order('id', { ascending: false })
      .range(from, to),
  );
  return rows.map((row) => ({ ...row, id: Number(row.id) }));
}

export type FullPost = Omit<PostRow, 'generated_keyword' | 'generated_type' | 'generated_photos'> & {
  content: string;
  reference: Record<string, unknown> | null;
  related_post_ids: number[];
};

export async function loadPost(where: { id?: number; slug?: string }): Promise<FullPost | null> {
  let query = supabase
    .from('blog_posts')
    .select(
      'id, slug, title, excerpt, content, category, tags, is_published, published_at, created_at, updated_at, primary_keyword, featured_image_url, show_wholesale_cta, reference',
    );
  query = where.id != null ? query.eq('id', where.id) : query.eq('slug', where.slug ?? '');
  const { data, error } = await query.maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const post = data as unknown as Omit<FullPost, 'related_post_ids'>;
  const related = await supabase
    .from('blog_post_related')
    .select('related_post_id, sort_order')
    .eq('post_id', post.id)
    .order('sort_order', { ascending: true });
  if (related.error) throw new Error(related.error.message);
  return {
    ...post,
    id: Number(post.id),
    related_post_ids: ((related.data ?? []) as Array<{ related_post_id: number }>).map((r) => Number(r.related_post_id)),
  };
}

/** The keyword each post aims at (its primary keyword, else the generator's), normalised. */
export function postKeyword(post: Pick<PostRow, 'primary_keyword'> & { generated_keyword?: string | null }): string {
  return normalizeKeyword(post.primary_keyword || post.generated_keyword || '');
}

export function usedKeywords(posts: PostRow[]): Map<string, PostRow> {
  const used = new Map<string, PostRow>();
  for (const post of posts) {
    const keyword = postKeyword(post);
    if (keyword && !used.has(keyword)) used.set(keyword, post);
  }
  return used;
}

/** Stock photos other posts already use, so a new post looks different. */
export function usedPhotoKeys(posts: PostRow[]): string[] {
  return [
    ...new Set(
      posts.flatMap((post) =>
        (Array.isArray(post.generated_photos) ? post.generated_photos : [])
          .map((photo) => String(photo?.key ?? ''))
          .filter((key) => key && !key.startsWith('catalogue:')),
      ),
    ),
  ];
}

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------

export async function loadKeywords(): Promise<KeywordRow[]> {
  const rows = await fetchAllRows<KeywordRow>((from, to) =>
    supabase.from('seo_keywords').select('*').order('id', { ascending: true }).range(from, to),
  );
  return rows.map((row) => ({ ...row, id: Number(row.id) }));
}

// ---------------------------------------------------------------------------
// The website: pages, product photos, host (cached for a few minutes)
// ---------------------------------------------------------------------------

type ProductRow = {
  id: number;
  slug: string | null;
  name: string;
  product_type: string;
  category: string | null;
  description: string | null;
  image_urls: unknown;
  image_url: string | null;
};

export type CatalogueItem = CatalogueEntry & { thumbUrl: string };

export type SiteContext = {
  siteUrl: string;
  siteHost: string;
  pages: InternalPage[];
  /** false when the live sitemap could not be read (store pages then come from the keyword list). */
  sitemapRead: boolean;
  catalogue: CatalogueItem[];
};

const SITE_TTL_MS = 10 * 60 * 1000;
const DEFAULT_SITE_URL = 'https://saigonexpress.com.au';
let siteCache: { at: number; value: Promise<SiteContext> } | null = null;

const KIND_BY_TYPE: Record<string, CatalogueEntry['kind']> = {
  alacarte: 'menu',
  catering: 'catering',
  wholesale: 'wholesale',
};

async function buildSiteContext(): Promise<SiteContext> {
  const [products, posts, targets, settings, sitemap] = await Promise.all([
    fetchAllRows<ProductRow>((from, to) =>
      supabase
        .from('products')
        .select('id, slug, name, product_type, category, description, image_urls, image_url')
        .in('product_type', ['alacarte', 'catering', 'wholesale'])
        .eq('is_available', true)
        .eq('is_published', true)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{ slug: string; title: string; published_at: string | null }>((from, to) =>
      supabase
        .from('blog_posts')
        .select('slug, title, published_at')
        .eq('is_published', true)
        .order('id', { ascending: true })
        .range(from, to),
    ),
    fetchAllRows<{ target_page: string }>((from, to) =>
      supabase.from('seo_keywords').select('target_page').neq('status', 'retired').order('id').range(from, to),
    ),
    fetchSettingsByKeys(['site_url']),
    sitemapPages().catch(() => null),
  ]);

  const siteUrl = (sitemap?.siteUrl || settings.site_url || DEFAULT_SITE_URL).replace(/\/$/, '');
  let siteHost = 'saigonexpress.com.au';
  try {
    siteHost = new URL(siteUrl).hostname.replace(/^www\./, '');
  } catch {
    // keep the default
  }
  const now = Date.now();
  const pages = buildInternalPages({
    products,
    posts: posts.filter((post) => !post.published_at || Date.parse(post.published_at) <= now),
    targetPages: [...new Set(targets.map((row) => row.target_page).filter(Boolean))],
    sitemapPaths: sitemap?.paths ?? [],
  });

  const withPhoto = products.map((product) => ({
    id: product.id,
    kind: KIND_BY_TYPE[product.product_type] ?? 'menu',
    name: product.name,
    category: product.category,
    description: product.description,
    imageUrls: product.image_urls,
    imageUrl: product.image_url,
    path: productPage(product)?.path ?? '/menu',
  }));
  const byId = new Map(products.map((product) => [String(product.id), product]));
  const catalogue = catalogueIndex(withPhoto).map((entry) => {
    const product = byId.get(entry.id);
    return { ...entry, thumbUrl: smallImageUrl(product?.image_urls, product?.image_url) ?? entry.imageUrl };
  });

  return { siteUrl, siteHost, pages, sitemapRead: !!sitemap?.paths.length, catalogue };
}

export function loadSiteContext(): Promise<SiteContext> {
  if (!siteCache || Date.now() - siteCache.at > SITE_TTL_MS) {
    const value = buildSiteContext();
    siteCache = { at: Date.now(), value };
    value.catch(() => {
      if (siteCache?.value === value) siteCache = null;
    });
  }
  return siteCache.value;
}

/** After a post is published or written, its page joins the list. */
export function forgetSiteContext(): void {
  siteCache = null;
}

// ---------------------------------------------------------------------------
// SEO settings (keys are never sent to the browser: only whether each is set)
// ---------------------------------------------------------------------------

export type SeoStatus = { config: SeoConfig; keys: AiConfig['seo']['keys'] | null };

let seoCache: { at: number; value: SeoStatus } | null = null;

export async function loadSeoStatus(): Promise<SeoStatus> {
  if (seoCache && Date.now() - seoCache.at < SITE_TTL_MS) return seoCache.value;
  try {
    const config = await getAiConfig();
    const value = { config: config.seo?.config ?? DEFAULT_SEO_CONFIG, keys: config.seo?.keys ?? null };
    seoCache = { at: Date.now(), value };
    return value;
  } catch {
    return { config: DEFAULT_SEO_CONFIG, keys: null };
  }
}

// ---------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------

/** The real size of an image (catalogue photos have no size stored), or null. */
export function imageSize(url: string, timeoutMs = 8000): Promise<{ width: number; height: number } | null> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => done(null), timeoutMs);
    function done(value: { width: number; height: number } | null) {
      window.clearTimeout(timer);
      img.onload = null;
      img.onerror = null;
      resolve(value);
    }
    img.onload = () => done(img.naturalWidth ? { width: img.naturalWidth, height: img.naturalHeight } : null);
    img.onerror = () => done(null);
    img.src = url;
  });
}

/**
 * A stock photo's preview as a base64 JPEG, or null. Claude is never given a stock photo's link:
 * Anthropic's servers would download it themselves, and Openverse's and Pixabay's robots.txt turn
 * them away, which fails the whole step. The browser fetches the thumbnail; where the library does
 * not allow that, admin-seo fetches the photo (never for Unsplash, whose download link counts a
 * use, and whose thumbnails the browser can fetch).
 */
export async function stockPreview(photo: PhotoCandidate, signal?: AbortSignal): Promise<string | null> {
  let blob: Blob | null = null;
  if (/^https:\/\//.test(photo.thumbUrl)) {
    try {
      const timeout = AbortSignal.timeout(10_000);
      const response = await fetch(photo.thumbUrl, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (response.ok && (response.headers.get('content-type') ?? '').startsWith('image/')) blob = await response.blob();
    } catch {
      blob = null;
    }
  }
  if (!blob && photo.provider !== 'unsplash' && !signal?.aborted) {
    try {
      const fetched = await fetchStockPhoto(photo.key, signal);
      if (fetched.base64) blob = base64ToBlob(fetched.base64, fetched.contentType);
    } catch {
      blob = null;
    }
  }
  if (!blob) return null;
  try {
    return await previewJpegBase64(blob);
  } catch {
    return null;
  }
}

/** The URLs Claude can be shown: https, and loadable from here (a broken one fails the whole step). */
export async function viewableUrls(urls: string[]): Promise<Set<string>> {
  const checks = await Promise.all(
    urls.map(async (url) => ((/^https:\/\//.test(url) && (await canLoadImage(url))) ? url : null)),
  );
  return new Set(checks.filter((url): url is string => !!url));
}
