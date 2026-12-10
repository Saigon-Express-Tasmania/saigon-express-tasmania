/**
 * Catalogue queries shared by the Menu scope's tools. Everything runs with the admin's own
 * Supabase session, so RLS applies exactly as on the dashboard pages.
 */
import { fetchSettingsByKeys } from '@/lib/settings';
import supabase from '@/lib/supabase/client';
import type { ProductType } from './pricing';

export type CategoryKind = 'menu' | 'catering' | 'wholesale';

export const KIND_BY_TYPE: Record<ProductType, CategoryKind> = {
  alacarte: 'menu',
  catering: 'catering',
  wholesale: 'wholesale',
};

/** Website cache tags (CACHE_TAGS in src/config/settings.ts). */
export const CACHE_TAG_BY_TYPE: Record<ProductType, string> = {
  alacarte: 'menu',
  catering: 'catering-packs',
  wholesale: 'wholesale-products',
};
export const OPTIONS_CACHE_TAG = 'product-customizations';
export const CATEGORIES_CACHE_TAG = 'categories';

export const TYPE_LABEL: Record<ProductType, string> = {
  alacarte: 'à la carte',
  catering: 'catering',
  wholesale: 'wholesale',
};

/** A problem with the tool input that the model can fix (sent back as an error tool_result). */
export class ToolInputError extends Error {}

// ---------------------------------------------------------------------------
// Paging past PostgREST's 1000-row limit
// ---------------------------------------------------------------------------

const PAGE = 1000;

type PageResult = { data: unknown[] | null; error: { message: string } | null };

export async function fetchAllRows<T>(page: (from: number, to: number) => PromiseLike<PageResult>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as T[]));
    if (!data || data.length < PAGE) return rows;
  }
}

function chunk<T>(values: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push(values.slice(i, i + size));
  return out;
}

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export type CategoryRow = {
  id: number;
  kind: CategoryKind;
  alias: string;
  name: string;
  description: string | null;
  sort_order: number;
  category_group_id: number | null;
  customization_ids: number[];
};

export type CategoryGroupRow = { id: number; kind: CategoryKind; name: string; alias: string; sort_order: number };

export async function loadCategories(): Promise<{ categories: CategoryRow[]; groups: CategoryGroupRow[] }> {
  const [categories, groups] = await Promise.all([
    supabase
      .from('categories')
      .select('id, kind, alias, name, description, sort_order, category_group_id, customization_ids')
      .order('kind')
      .order('sort_order')
      .order('id'),
    supabase.from('category_groups').select('id, kind, name, alias, sort_order').order('sort_order'),
  ]);
  if (categories.error) throw new Error(categories.error.message);
  if (groups.error) throw new Error(groups.error.message);
  return {
    categories: ((categories.data ?? []) as CategoryRow[]).map((row) => ({
      ...row,
      id: Number(row.id),
      category_group_id: row.category_group_id == null ? null : Number(row.category_group_id),
      customization_ids: (row.customization_ids ?? []).map(Number),
    })),
    groups: ((groups.data ?? []) as CategoryGroupRow[]).map((row) => ({ ...row, id: Number(row.id) })),
  };
}

/** Product ids per category, from the links plus the older products.category_id column. */
export async function loadCategoryMembership(): Promise<{
  byCategory: Map<number, Set<number>>;
  available: Set<number>;
}> {
  const [links, products] = await Promise.all([
    fetchAllRows<{ product_id: number; category_id: number }>((from, to) =>
      supabase.from('product_categories').select('product_id, category_id').order('product_id').range(from, to),
    ),
    fetchAllRows<{ id: number; category_id: number | null; is_available: boolean }>((from, to) =>
      supabase.from('products').select('id, category_id, is_available').order('id').range(from, to),
    ),
  ]);
  const byCategory = new Map<number, Set<number>>();
  const add = (categoryId: number, productId: number) => {
    const set = byCategory.get(categoryId) ?? new Set<number>();
    set.add(productId);
    byCategory.set(categoryId, set);
  };
  for (const link of links) add(Number(link.category_id), Number(link.product_id));
  const available = new Set<number>();
  for (const product of products) {
    if (product.category_id != null) add(Number(product.category_id), Number(product.id));
    if (product.is_available) available.add(Number(product.id));
  }
  return { byCategory, available };
}

async function productIdsInCategories(categoryIds: number[]): Promise<Set<number>> {
  const [links, legacy] = await Promise.all([
    supabase.from('product_categories').select('product_id').in('category_id', categoryIds).limit(5000),
    supabase.from('products').select('id').in('category_id', categoryIds).limit(5000),
  ]);
  if (links.error) throw new Error(links.error.message);
  if (legacy.error) throw new Error(legacy.error.message);
  return new Set([
    ...(links.data ?? []).map((row) => Number((row as { product_id: number }).product_id)),
    ...(legacy.data ?? []).map((row) => Number((row as { id: number }).id)),
  ]);
}

export async function categoryIdByAlias(alias: string): Promise<number> {
  const { data, error } = await supabase.from('categories').select('id').eq('alias', alias.trim()).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new ToolInputError(`No category has the alias "${alias}". Use list_categories to find it.`);
  return Number((data as { id: number }).id);
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export const PRODUCT_COLUMNS =
  'id, product_type, name, slug, description, price, unit_price, wholesale_price, prices, serves, includes, tag, note, unit, sku, is_available, is_published, is_popular, spicy_level, energy, sort_order, ingredients, food_content, category_id, customization_ids, customizations_disabled, image_urls, image_url';

export type ProductRow = {
  id: number;
  product_type: ProductType;
  name: string;
  slug: string;
  description: string;
  price: string;
  unit_price: string;
  wholesale_price: string | null;
  prices: unknown;
  serves: string | null;
  includes: unknown;
  tag: string;
  note: string | null;
  unit: string;
  sku: string | null;
  is_available: boolean;
  is_published: boolean;
  is_popular: boolean;
  spicy_level: number;
  energy: number;
  sort_order: number;
  ingredients: unknown;
  food_content: unknown;
  category_id: number | null;
  customization_ids: number[] | null;
  customizations_disabled: boolean;
  image_urls: unknown;
  image_url: string | null;
};

function normaliseProduct(row: ProductRow): ProductRow {
  return {
    ...row,
    id: Number(row.id),
    category_id: row.category_id == null ? null : Number(row.category_id),
    customization_ids: (row.customization_ids ?? []).map(Number),
  };
}

export async function loadProducts(ids: number[]): Promise<ProductRow[]> {
  const unique = [...new Set(ids)];
  const rows: ProductRow[] = [];
  for (const part of chunk(unique, 200)) {
    const { data, error } = await supabase.from('products').select(PRODUCT_COLUMNS).in('id', part);
    if (error) throw new Error(error.message);
    rows.push(...((data ?? []) as unknown as ProductRow[]).map(normaliseProduct));
  }
  const order = new Map(unique.map((id, index) => [id, index]));
  return rows.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

export type ProductFilter = {
  product_type?: ProductType;
  category_ids?: number[];
  category_alias?: string;
  query?: string;
  ids?: number[];
  availability?: 'available' | 'hidden' | 'all';
};

const TYPE_ORDER: Record<string, number> = { alacarte: 0, catering: 1, wholesale: 2 };

function sortProducts(a: ProductRow, b: ProductRow): number {
  return (
    (TYPE_ORDER[a.product_type] ?? 9) - (TYPE_ORDER[b.product_type] ?? 9) ||
    a.sort_order - b.sort_order ||
    a.id - b.id
  );
}

function cleanSearchText(text: string | undefined): string {
  return (text ?? '').replace(/[,()*%\\:"]/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Products matching every given filter, sorted like the dashboard (type, sort order, id).
 * Returns one page and the total number of matches.
 */
export async function findProducts(
  filter: ProductFilter,
  page: { limit: number; offset: number },
): Promise<{ rows: ProductRow[]; total: number }> {
  let ids: number[] | null = filter.ids?.length ? [...new Set(filter.ids)] : null;

  const categoryIds = [...(filter.category_ids ?? [])];
  if (filter.category_alias?.trim()) categoryIds.push(await categoryIdByAlias(filter.category_alias));
  if (categoryIds.length > 0) {
    const inCategories = await productIdsInCategories(categoryIds);
    ids = ids ? ids.filter((id) => inCategories.has(id)) : [...inCategories];
  }
  if (ids && ids.length === 0) return { rows: [], total: 0 };

  const text = cleanSearchText(filter.query);
  const query = (withCount: boolean) => {
    let next = supabase.from('products').select(PRODUCT_COLUMNS, withCount ? { count: 'exact' } : undefined);
    if (filter.product_type) next = next.eq('product_type', filter.product_type);
    if (filter.availability === 'available') next = next.eq('is_available', true);
    if (filter.availability === 'hidden') next = next.eq('is_available', false);
    if (text) next = next.or(`name.ilike."%${text}%",description.ilike."%${text}%"`);
    return next;
  };

  if (ids) {
    // Known ids (from categories or the input): fetch them all, then page here.
    const rows: ProductRow[] = [];
    for (const part of chunk(ids, 200)) {
      const { data, error } = await query(false).in('id', part);
      if (error) throw new Error(error.message);
      rows.push(...((data ?? []) as unknown as ProductRow[]).map(normaliseProduct));
    }
    rows.sort(sortProducts);
    return { rows: rows.slice(page.offset, page.offset + page.limit), total: rows.length };
  }

  const { data, error, count } = await query(true)
    .order('product_type')
    .order('sort_order')
    .order('id')
    .range(page.offset, page.offset + page.limit - 1);
  if (error) throw new Error(error.message);
  return {
    rows: ((data ?? []) as unknown as ProductRow[]).map(normaliseProduct),
    total: count ?? data?.length ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Options (customizations)
// ---------------------------------------------------------------------------

export type OptionGroupRow = {
  id: number;
  kind: CategoryKind;
  key: string;
  title: string;
  type: 'single' | 'multi';
  required: boolean;
  sort_order: number;
};

export type OptionRow = {
  id: number;
  customization_id: number;
  key: string;
  title: string;
  price: number;
  sort_order: number;
};

export async function loadOptionGroups(filter: { kind?: CategoryKind; ids?: number[] } = {}): Promise<{
  groups: OptionGroupRow[];
  options: OptionRow[];
}> {
  let groupQuery = supabase
    .from('product_customizations')
    .select('id, kind, key, title, type, required, sort_order')
    .order('kind')
    .order('sort_order')
    .order('id');
  if (filter.kind) groupQuery = groupQuery.eq('kind', filter.kind);
  if (filter.ids?.length) groupQuery = groupQuery.in('id', filter.ids);
  const { data: groupData, error: groupError } = await groupQuery;
  if (groupError) throw new Error(groupError.message);
  const groups = ((groupData ?? []) as OptionGroupRow[]).map((row) => ({ ...row, id: Number(row.id) }));
  if (groups.length === 0) return { groups, options: [] };

  const options = await fetchAllRows<OptionRow>((from, to) =>
    supabase
      .from('product_customization_options')
      .select('id, customization_id, key, title, price, sort_order')
      .in('customization_id', groups.map((group) => group.id))
      .order('customization_id')
      .order('sort_order')
      .order('id')
      .range(from, to),
  );
  return {
    groups,
    options: options.map((row) => ({
      ...row,
      id: Number(row.id),
      customization_id: Number(row.customization_id),
      price: Number(row.price),
    })),
  };
}

export async function loadOptions(ids: number[]): Promise<OptionRow[]> {
  const rows: OptionRow[] = [];
  for (const part of chunk([...new Set(ids)], 200)) {
    const { data, error } = await supabase
      .from('product_customization_options')
      .select('id, customization_id, key, title, price, sort_order')
      .in('id', part);
    if (error) throw new Error(error.message);
    rows.push(
      ...((data ?? []) as OptionRow[]).map((row) => ({
        ...row,
        id: Number(row.id),
        customization_id: Number(row.customization_id),
        price: Number(row.price),
      })),
    );
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

let siteUrlCache: string | null = null;

/** Image URLs in the catalogue may be relative to the website ("/images/…"). */
export async function absoluteImageUrl(url: string | null): Promise<string | null> {
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return url;
  if (siteUrlCache == null) {
    const settings = await fetchSettingsByKeys(['site_url']);
    siteUrlCache = (settings.site_url ?? '').trim().replace(/\/+$/, '');
  }
  if (!siteUrlCache) return null;
  return `${siteUrlCache}${url.startsWith('/') ? '' : '/'}${url}`;
}
