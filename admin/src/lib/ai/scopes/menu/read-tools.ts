/**
 * Read tools of the Menu scope. They return compact JSON (empty fields left out) so the model
 * sees what it needs for few tokens.
 */
import type { z } from 'zod';
import { loadProductCategoriesByProductIds } from '@/lib/product-categories';
import supabase from '@/lib/supabase/client';
import { parseFoodContent } from '@/types/FoodContent';
import { parseMenuItemIngredient } from '@/types/MenuItem';
import { canLoadImage, productPreviewUrl } from '../../product-images';
import type { ToolResult } from '../../types';
import {
  absoluteImageUrl,
  findProducts,
  loadCategories,
  loadCategoryMembership,
  loadOptionGroups,
  loadProducts,
  fetchAllRows,
  type CategoryRow,
  type ProductRow,
} from './data';
import type {
  getProductsInput,
  getRecentChangesInput,
  listCategoriesInput,
  listCustomizationsInput,
  searchProductsInput,
  viewProductImagesInput,
} from './tools';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Drops null, undefined, "", [] and {} (keeps false and 0). */
export function dropEmpty<T extends Record<string, unknown>>(value: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (item == null || item === '') continue;
    if (Array.isArray(item) && item.length === 0) continue;
    if (typeof item === 'object' && !Array.isArray(item) && Object.keys(item).length === 0) continue;
    out[key] = item;
  }
  return out as Partial<T>;
}

export function jsonResult(value: unknown, summary: string): ToolResult {
  return { content: JSON.stringify(value), summary };
}

function truncate(text: string | null | undefined, max: number): string {
  const value = (text ?? '').trim();
  return value.length > max ? `${value.slice(0, max - 1)}…` : value;
}

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function tiers(value: unknown): Array<{ size: string; price: string; serves: string }> {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    return { size: String(row.size ?? ''), price: String(row.price ?? ''), serves: String(row.serves ?? '') };
  });
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)) : [];
}

function categoryNames(categories: CategoryRow[]): Map<number, string> {
  return new Map(categories.map((category) => [category.id, category.name]));
}

/** One line of search results. */
function compactProduct(row: ProductRow, names: Map<number, string>, withDescription: boolean) {
  const base = {
    id: row.id,
    type: row.product_type,
    name: row.name,
    price: row.price,
    unit_price: row.product_type === 'alacarte' ? '' : row.unit_price,
    wholesale_price: row.wholesale_price,
    tiers: row.product_type === 'catering' ? tiers(row.prices).map((tier) => `${tier.size}: ${tier.price}`) : [],
    unit: row.product_type === 'wholesale' ? row.unit : '',
    category: row.category_id != null ? (names.get(row.category_id) ?? `#${row.category_id}`) : '',
    available: row.is_available,
    published: row.is_published ? undefined : false,
    sort_order: row.sort_order,
    description: withDescription ? row.description : undefined,
  };
  return dropEmpty(base);
}

// ---------------------------------------------------------------------------
// list_categories
// ---------------------------------------------------------------------------

export async function listCategories(input: z.output<typeof listCategoriesInput>): Promise<ToolResult> {
  const [{ categories, groups }, membership] = await Promise.all([loadCategories(), loadCategoryMembership()]);
  const groupNames = new Map(groups.map((group) => [group.id, group.name]));
  const rows = categories
    .filter((category) => !input.kind || category.kind === input.kind)
    .map((category) => {
      const products = membership.byCategory.get(category.id) ?? new Set<number>();
      const available = [...products].filter((id) => membership.available.has(id)).length;
      return dropEmpty({
        id: category.id,
        kind: category.kind,
        alias: category.alias,
        name: category.name,
        group: category.category_group_id != null ? groupNames.get(category.category_group_id) : undefined,
        products: products.size,
        available,
        sort_order: category.sort_order,
        option_group_ids: category.customization_ids,
        description: truncate(category.description, 120),
      });
    });
  return jsonResult({ categories: rows }, `Listed ${plural(rows.length, 'category', 'categories')}`);
}

// ---------------------------------------------------------------------------
// search_products
// ---------------------------------------------------------------------------

export async function searchProducts(input: z.output<typeof searchProductsInput>): Promise<ToolResult> {
  const [{ rows, total }, { categories }] = await Promise.all([
    findProducts(input, { limit: input.limit, offset: input.offset }),
    loadCategories(),
  ]);
  const names = categoryNames(categories);
  const products = rows.map((row) => compactProduct(row, names, input.include_description));
  const more = input.offset + rows.length < total;
  return jsonResult(
    {
      total,
      offset: input.offset,
      returned: rows.length,
      ...(more ? { next_offset: input.offset + rows.length } : {}),
      products,
    },
    total === 0 ? 'Found no products' : `Found ${plural(total, 'product')}`,
  );
}

// ---------------------------------------------------------------------------
// get_products
// ---------------------------------------------------------------------------

function ingredientsForModel(value: unknown): Record<string, unknown> {
  const parsed = parseMenuItemIngredient(value);
  const nutrition = Object.fromEntries(
    Object.entries(parsed.nutritionalInformation).map(([key, entry]) => [key, dropEmpty(entry)]),
  );
  return dropEmpty({ ...parsed, nutritionalInformation: nutrition });
}

function foodFlags(value: unknown): string[] {
  const parsed = parseFoodContent(value) as unknown as Record<string, boolean>;
  return Object.entries(parsed)
    .filter(([, on]) => on)
    .map(([key]) => key);
}

export async function getProducts(input: z.output<typeof getProductsInput>): Promise<ToolResult> {
  const [products, { categories }, { groups }] = await Promise.all([
    loadProducts(input.ids),
    loadCategories(),
    loadOptionGroups(),
  ]);
  const links = await loadProductCategoriesByProductIds(products.map((product) => product.id));
  const categoryById = new Map(categories.map((category) => [category.id, category]));
  const groupTitle = new Map(groups.map((group) => [group.id, `${group.title} (#${group.id})`]));

  const rows = await Promise.all(
    products.map(async (product) => {
      const assignments = links.get(product.id) ?? [];
      const categoryList =
        assignments.length > 0
          ? assignments.map((link) => ({
              id: link.categoryId,
              name: categoryById.get(link.categoryId)?.name ?? '?',
              primary: link.isPrimary || undefined,
            }))
          : product.category_id != null
            ? [{ id: product.category_id, name: categoryById.get(product.category_id)?.name ?? '?', primary: true }]
            : [];

      const primaryId = assignments.find((link) => link.isPrimary)?.categoryId ?? product.category_id;
      const own = product.customization_ids ?? [];
      const fromCategory = primaryId != null ? (categoryById.get(primaryId)?.customization_ids ?? []) : [];
      const optionGroups = product.customizations_disabled
        ? { source: 'switched off for this product', groups: [] as string[] }
        : own.length > 0
          ? { source: "the product's own list", groups: own.map((id) => groupTitle.get(id) ?? `#${id}`) }
          : { source: 'its primary category', groups: fromCategory.map((id) => groupTitle.get(id) ?? `#${id}`) };

      const photo = await absoluteImageUrl(productPreviewUrl(product.image_urls, product.image_url));
      const type = product.product_type;

      return dropEmpty({
        id: product.id,
        type,
        name: product.name,
        // The page address (/menu/<slug> or /catering/<slug>); wholesale items have no page.
        slug: type === 'wholesale' ? '' : product.slug,
        description: product.description,
        price: product.price,
        unit_price: type === 'alacarte' ? '' : product.unit_price,
        wholesale_price: product.wholesale_price,
        prices: type === 'catering' ? tiers(product.prices) : [],
        serves: type === 'catering' ? product.serves : '',
        includes: type === 'catering' ? stringList(product.includes) : [],
        tag: product.tag,
        note: product.note,
        unit: type === 'wholesale' ? product.unit : '',
        sku: product.sku,
        is_available: product.is_available,
        is_published: product.is_published,
        is_popular: type === 'alacarte' ? product.is_popular : undefined,
        spicy_level: type === 'alacarte' ? product.spicy_level : undefined,
        energy: type === 'alacarte' ? product.energy : undefined,
        sort_order: product.sort_order,
        categories: categoryList,
        option_groups: optionGroups,
        ingredients: type === 'alacarte' ? ingredientsForModel(product.ingredients) : {},
        food_content: type === 'alacarte' ? foodFlags(product.food_content) : [],
        photo: photo ?? 'none',
      });
    }),
  );

  const found = new Set(products.map((product) => product.id));
  const missing = input.ids.filter((id) => !found.has(id));
  return jsonResult(
    { products: rows, ...(missing.length ? { not_found: missing } : {}) },
    `Read ${plural(rows.length, 'product')}`,
  );
}

// ---------------------------------------------------------------------------
// list_customizations
// ---------------------------------------------------------------------------

export async function listCustomizations(input: z.output<typeof listCustomizationsInput>): Promise<ToolResult> {
  const [{ groups, options }, { categories }, overrides] = await Promise.all([
    loadOptionGroups({ kind: input.kind }),
    loadCategories(),
    fetchAllRows<{ id: number; customization_ids: number[] | null }>((from, to) =>
      supabase
        .from('products')
        .select('id, customization_ids')
        .not('customization_ids', 'eq', '{}')
        .order('id')
        .range(from, to),
    ),
  ]);

  const rows = groups.map((group) => {
    const usedBy = categories
      .filter((category) => category.customization_ids.includes(group.id))
      .map((category) => category.name);
    const ownLists = overrides.filter((product) => (product.customization_ids ?? []).map(Number).includes(group.id));
    return dropEmpty({
      id: group.id,
      kind: group.kind,
      key: group.key,
      title: group.title,
      type: group.type,
      required: group.required || undefined,
      used_by_categories: usedBy,
      products_with_own_list: ownLists.length || undefined,
      options: options
        .filter((option) => option.customization_id === group.id)
        .map((option) => ({ id: option.id, title: option.title, price: option.price })),
    });
  });
  return jsonResult({ option_groups: rows }, `Listed ${plural(rows.length, 'option group')}`);
}

// ---------------------------------------------------------------------------
// view_product_images
// ---------------------------------------------------------------------------

export async function viewProductImages(input: z.output<typeof viewProductImagesInput>): Promise<ToolResult> {
  const products = await loadProducts(input.ids);
  const content: NonNullable<Exclude<ToolResult['content'], string>> = [];
  let shown = 0;
  for (const product of products) {
    const url = await absoluteImageUrl(productPreviewUrl(product.image_urls, product.image_url));
    // The API downloads URL images itself; one it cannot fetch would fail the whole request,
    // so only send URLs that load here.
    if (url && url.startsWith('https://') && (await canLoadImage(url))) {
      content.push({ type: 'text', text: `#${product.id} ${product.name}:` });
      content.push({ type: 'image', source: { type: 'url', url } });
      shown++;
    } else {
      content.push({
        type: 'text',
        text: `#${product.id} ${product.name}: ${url ? 'the photo could not be loaded' : 'no photo'}.`,
      });
    }
  }
  const found = new Set(products.map((product) => product.id));
  const missing = input.ids.filter((id) => !found.has(id));
  if (missing.length) content.push({ type: 'text', text: `Not found: ${missing.join(', ')}` });
  return { content, summary: `Looked at ${plural(shown, 'photo')}` };
}

// ---------------------------------------------------------------------------
// get_recent_changes
// ---------------------------------------------------------------------------

type ChangeLogRow = {
  id: number;
  created_at: string;
  tool: string;
  summary: string | null;
  table_name: string;
  record_id: string;
  label: string | null;
  status: string;
  before: unknown;
  after: unknown;
  error: string | null;
};

function shortJson(value: unknown, max = 300): unknown {
  if (value == null) return undefined;
  const text = JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max - 1)}…` : value;
}

export async function getRecentChanges(input: z.output<typeof getRecentChangesInput>): Promise<ToolResult> {
  let query = supabase
    .from('ai_changes')
    .select('id, created_at, tool, summary, table_name, record_id, label, status, before, after, error')
    .order('created_at', { ascending: false })
    .limit(input.limit);
  if (input.product_id) {
    query = query.in('table_name', ['products', 'product_categories']).eq('record_id', String(input.product_id));
  }
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  const rows = ((data ?? []) as ChangeLogRow[]).map((row) =>
    dropEmpty({
      when: row.created_at,
      tool: row.tool,
      summary: row.summary,
      table: row.table_name,
      record: row.record_id,
      label: row.label,
      status: row.status,
      before: shortJson(row.before),
      after: shortJson(row.after),
      error: row.error,
    }),
  );
  return jsonResult({ changes: rows }, `Read ${plural(rows.length, 'logged change')}`);
}
