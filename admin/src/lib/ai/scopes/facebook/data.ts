/**
 * What the Facebook scope reads, with the admin's own session (RLS applies): the website's menu,
 * stores, promotions and pages, sales totals (fb_product_sales, no customer data), trends, the
 * day's research, seed pictures, the Page's old posts and our own posts. A port of what
 * fbposter's shop.py, trends.py and seeds.py read.
 */
import { fetchSettingsByKeys } from '@/lib/settings';
import supabase from '@/lib/supabase/client';
import { collectTrends, fetchSitemap } from '@/lib/facebook/read-api';
import { fetchAllRows } from '../menu/data';
import { DEFAULT_SITE, hobartParts, type Shape, short, type SiteInfo } from './checks';
import {
  type ArchivePost,
  type Dish,
  matchStorePages,
  photoAddress,
  type PostRow,
  type Promotion,
  type SeedRow,
  type Store,
  type Trend,
} from './planning';

export const FB_CONFIG_KEYS = [
  'facebook_brief',
  'playbook',
  'event_pages',
  'research_model',
  'check_model',
  'seed_model',
  'default_shape',
] as const;
export type FbConfigKey = (typeof FB_CONFIG_KEYS)[number];
export type FbConfig = Partial<Record<FbConfigKey, string>>;

export const DEFAULT_MODELS = {
  // fbposter: RESEARCH sonnet, the main model checks images, SEED haiku.
  research_model: 'claude-sonnet-5-5',
  check_model: 'claude-opus-5-5',
  seed_model: 'claude-haiku-5-5',
} as const;

const TREND_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const SHOP_TTL_MS = 10 * 60 * 1000;

export async function loadFbConfig(): Promise<FbConfig> {
  const { data, error } = await supabase.from('fb_config').select('key, value');
  if (error) throw new Error(`Could not read the Facebook posts settings: ${error.message}`);
  return Object.fromEntries((data ?? []).map((row) => [row.key as string, String(row.value ?? '')])) as FbConfig;
}

export async function saveFbConfig(values: FbConfig): Promise<void> {
  const rows = Object.entries(values).map(([key, value]) => ({ key, value: value ?? '' }));
  if (!rows.length) return;
  const { error } = await supabase.from('fb_config').upsert(rows, { onConflict: 'key' });
  if (error) throw new Error(`Could not save the Facebook posts settings: ${error.message}`);
}

export function configModel(config: FbConfig, key: keyof typeof DEFAULT_MODELS): string {
  return config[key]?.trim() || DEFAULT_MODELS[key];
}

export function configShape(config: FbConfig): Shape {
  return config.default_shape === 'portrait' ? 'portrait' : 'square';
}

// ---------------------------------------------------------------------------
// The shop
// ---------------------------------------------------------------------------

export type Shop = {
  dishes: Dish[];
  stores: Store[];
  promotions: Promotion[];
  site: SiteInfo;
  /** null: sales were not read. */
  ordersCounted: number | null;
  problems: string[];
};

type ProductRecord = {
  id: number;
  name: string | null;
  category: string | null;
  slug: string | null;
  is_popular: boolean | null;
  image_urls: unknown;
  image_url: string | null;
  product_type: string;
};

type SalesAnswer = {
  orders_counted: number;
  products: Array<{ product_id: number; sold_30: number; sold_90: number; requested_90: number }>;
};

let shopCache: { at: number; shop: Shop } | null = null;

export async function loadShop(options: { fresh?: boolean } = {}): Promise<Shop> {
  if (!options.fresh && shopCache && Date.now() - shopCache.at < SHOP_TTL_MS) return shopCache.shop;
  const problems: string[] = [];

  const [products, promotions, stores, settings] = await Promise.all([
    fetchAllRows<ProductRecord>((from, to) =>
      supabase
        .from('products')
        .select('id, name, category, slug, is_popular, image_urls, image_url, product_type')
        .in('product_type', ['alacarte', 'catering'])
        .eq('is_available', true)
        .eq('is_published', true)
        .order('id')
        .range(from, to),
    ),
    supabase
      .from('promotions')
      .select('id, title, description, badge, discount_label, cta_href, starts_at, expires_at')
      .eq('is_active', true)
      .order('sort_order')
      .order('id'),
    supabase.from('store_locations').select('id, name, suburb, delivery_url').eq('is_active', true).order('sort_order').order('id'),
    fetchSettingsByKeys(['site_url']),
  ]);
  if (promotions.error) throw new Error(`Could not read the promotions: ${promotions.error.message}`);
  if (stores.error) throw new Error(`Could not read the stores: ${stores.error.message}`);

  const dishes: Dish[] = products
    .filter((row) => row.name?.trim())
    .map((row) => {
      const kind = row.product_type === 'catering' ? 'catering' : 'menu';
      const slug = row.slug?.trim() ?? '';
      return {
        id: row.id,
        kind,
        name: row.name!.trim(),
        category: row.category?.trim() ?? '',
        popular: row.is_popular === true,
        photo: photoAddress(row.image_urls, row.image_url),
        // Same as shop.py: /menu/<slug> or /catering/<slug>, the id when there is no slug.
        link: `/${kind}/${slug ? encodeURIComponent(slug) : row.id}`,
        sold_30: null,
        sold_90: null,
        requested_90: null,
      };
    });

  let ordersCounted: number | null = null;
  const sales = await supabase.rpc('fb_product_sales');
  if (sales.error) {
    problems.push(`Sales totals were not read (${sales.error.message}). Posts are planned without knowing what sells.`);
  } else {
    const answer = sales.data as SalesAnswer;
    ordersCounted = answer.orders_counted;
    const byId = new Map(answer.products.map((item) => [item.product_id, item]));
    for (const dish of dishes) {
      const found = byId.get(dish.id);
      dish.sold_30 = found?.sold_30 ?? 0;
      dish.sold_90 = found?.sold_90 ?? 0;
      dish.requested_90 = found?.requested_90 ?? 0;
    }
  }

  const value = (settings.site_url ?? '').trim();
  const siteUrl = /^https:\/\/[a-z0-9.-]+\/?$/.test(value) ? value.replace(/\/$/, '') : DEFAULT_SITE;
  let pages: string[] = [];
  try {
    pages = (await fetchSitemap()).paths;
  } catch (err) {
    problems.push(err instanceof Error ? err.message : 'The website\'s page list could not be read.');
  }

  const storeList: Store[] = (stores.data ?? [])
    .filter((row) => String(row.name ?? '').trim())
    .map((row) => {
      let ordering = String(row.delivery_url ?? '').trim();
      if (ordering && !ordering.includes('://')) ordering = `https://${ordering}`;
      return {
        id: Number(row.id),
        name: String(row.name).trim(),
        suburb: String(row.suburb ?? '').trim(),
        ordering: ordering.startsWith('https://') ? ordering : '',
        page: '',
      };
    });
  matchStorePages(storeList, pages);

  const promotionList: Promotion[] = (promotions.data ?? [])
    .filter((row) => String(row.title ?? '').trim())
    .map((row) => ({
      id: Number(row.id),
      title: String(row.title).trim(),
      about: short(String(row.description ?? '')),
      label: String(row.discount_label ?? '').trim() || String(row.badge ?? '').trim(),
      link: String(row.cta_href ?? '').trim(),
      starts_at: (row.starts_at as string | null) ?? null,
      expires_at: (row.expires_at as string | null) ?? null,
    }));

  const orderingHosts = storeList
    .map((store) => {
      try {
        return new URL(store.ordering).hostname;
      } catch {
        return '';
      }
    })
    .filter(Boolean);

  const shop: Shop = {
    dishes,
    stores: storeList,
    promotions: promotionList,
    site: { site: siteUrl, pages, orderingHosts },
    ordersCounted,
    problems,
  };
  shopCache = { at: Date.now(), shop };
  return shop;
}

// ---------------------------------------------------------------------------
// Trends and research
// ---------------------------------------------------------------------------

export type TrendSnapshot = { id: number; generated_at: string; origin: string; items: Trend[] };

export async function latestTrends(): Promise<TrendSnapshot | null> {
  const { data, error } = await supabase
    .from('fb_trend_snapshots')
    .select('id, generated_at, origin, items')
    .order('generated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the search trends: ${error.message}`);
  return (data as TrendSnapshot | null) ?? null;
}

/** The latest trends, collected first (free) when they are more than a day old. */
export async function freshTrends(signal?: AbortSignal): Promise<{ snapshot: TrendSnapshot | null; warnings: string[] }> {
  const saved = await latestTrends();
  if (saved && Date.now() - new Date(saved.generated_at).getTime() < TREND_MAX_AGE_MS) return { snapshot: saved, warnings: [] };
  try {
    await collectTrends(signal);
    return { snapshot: await latestTrends(), warnings: [] };
  } catch (err) {
    const problem = err instanceof Error ? err.message : String(err);
    if (!saved) return { snapshot: null, warnings: [`No search trends were used: collecting them failed. ${problem}`] };
    const days = Math.floor((Date.now() - new Date(saved.generated_at).getTime()) / 86_400_000);
    return { snapshot: saved, warnings: [`Search trends are ${days} days old: collecting new ones failed. ${problem}`] };
  }
}

export type Research = { day: string; notes: string; sources: Array<{ url: string; title: string }>; model: string; cost_usd: number; created_at: string };

export function hobartDay(now = new Date()): string {
  return hobartParts(now).date;
}

export async function loadResearch(day = hobartDay()): Promise<Research | null> {
  const { data, error } = await supabase.from('fb_web_research').select('*').eq('day', day).maybeSingle();
  if (error) throw new Error(`Could not read the web research: ${error.message}`);
  return (data as Research | null) ?? null;
}

export async function saveResearch(research: Omit<Research, 'created_at'>): Promise<void> {
  const { error } = await supabase.from('fb_web_research').upsert(research, { onConflict: 'day' });
  if (error) throw new Error(`Could not save the web research: ${error.message}`);
}

// ---------------------------------------------------------------------------
// Pictures and posts
// ---------------------------------------------------------------------------

export function loadSeedRows(): Promise<SeedRow[]> {
  return fetchAllRows<SeedRow>((from, to) =>
    supabase
      .from('fb_seed_pictures')
      .select('id, photo_ids, image_url, image_path, width, height, look, description, skipped')
      .order('id')
      .range(from, to),
  );
}

export function loadArchive(): Promise<ArchivePost[]> {
  return fetchAllRows<ArchivePost>((from, to) =>
    supabase
      .from('fb_archive_posts')
      .select('id, message, created_time, permalink, reactions, comments, shares, photos')
      .order('created_time', { ascending: false, nullsFirst: false })
      .range(from, to),
  );
}

export const POST_COLUMNS =
  'id, name, status, post_type, caption, link, images, schedule_at, generated, origin, conversation_id, reject_reason, rejected_at, fb_post_id, permalink, published_at, published_caption, created_at, updated_at';

export async function loadPosts(options: { status?: string[]; limit?: number } = {}): Promise<PostRow[]> {
  let query = supabase.from('fb_posts').select(POST_COLUMNS).order('created_at', { ascending: false }).limit(options.limit ?? 500);
  if (options.status?.length) query = query.in('status', options.status);
  const { data, error } = await query;
  if (error) throw new Error(`Could not read the Facebook posts: ${error.message}`);
  return (data ?? []) as unknown as PostRow[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function findPost(reference: string): Promise<PostRow | null> {
  const column = UUID.test(reference.trim()) ? 'id' : 'name';
  const { data, error } = await supabase.from('fb_posts').select(POST_COLUMNS).eq(column, reference.trim()).maybeSingle();
  if (error) throw new Error(`Could not read the post: ${error.message}`);
  return (data as unknown as PostRow | null) ?? null;
}

/** Names taken by other posts that start like this one. */
export async function takenNames(base: string): Promise<string[]> {
  const { data, error } = await supabase.from('fb_posts').select('name').like('name', `${base}%`);
  if (error) throw new Error(`Could not check the post names: ${error.message}`);
  return (data ?? []).map((row) => String(row.name));
}
