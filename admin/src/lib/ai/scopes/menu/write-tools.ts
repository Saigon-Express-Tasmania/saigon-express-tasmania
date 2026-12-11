/**
 * Write tools of the Menu scope. None of them writes to the catalogue: each builds a proposal
 * (before → after per record) and hands it to `context.propose`, which logs it and shows it to
 * the admin (or applies it at once when Auto-apply is on).
 */
import type { z } from 'zod';
import { cateringCheckoutProblems, parseCatalogUnitPriceAmount, parsePlainCatalogPriceLabel } from '@/lib/catering-pricing';
import { nextProductId } from '@/lib/products';
import { slugFromName } from '@/lib/slug';
import supabase from '@/lib/supabase/client';
import { emptyFoodContent, parseFoodContent, serializeFoodContent } from '@/types/FoodContent';
import {
  emptyMenuItemIngredient,
  isMenuItemIngredientEmpty,
  parseMenuItemIngredient,
  serializeMenuItemIngredient,
  type MenuItemIngredient,
} from '@/types/MenuItem';
import { generateImage } from '../../api';
import { readProductCategoryLinks } from '../../changes';
import { sameLinks, sameValues } from '../../compare';
import { productPreviewUrl, smallJpegBase64, uploadDraftImage } from '../../product-images';
import type { ChangeRow, ChangeSet, ToolContext, ToolResult } from '../../types';
import {
  CACHE_TAG_BY_TYPE,
  CATEGORIES_CACHE_TAG,
  KIND_BY_TYPE,
  OPTIONS_CACHE_TAG,
  TYPE_LABEL,
  ToolInputError,
  absoluteImageUrl,
  findProducts,
  loadCategories,
  loadOptionGroups,
  loadOptions,
  loadProducts,
  type CategoryKind,
  type ProductRow,
} from './data';
import { uniqueOptionKey } from './option-key';
import {
  adjustAmount,
  adjustProductPrices,
  defaultPriceFields,
  formatAmountLike,
  type PriceField,
  type ProductType,
} from './pricing';
import type {
  addCustomizationOptionsInput,
  adjustOptionPricesInput,
  adjustPricesInput,
  createProductInput,
  generateProductImageInput,
  productPatch,
  setProductCategoriesInput,
  setProductCustomizationsInput,
  updateCategoriesInput,
  updateCustomizationOptionsInput,
  updateProductsInput,
} from './tools';

type NewRow = Omit<ChangeRow, 'key' | 'status'>;

const MAX_PRICE_TARGETS = 300;

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** What the model is told after a proposal; the admin sees the proposal card. */
function proposalResult(set: ChangeSet, skipped: string[], context: ToolContext): ToolResult {
  const lines: string[] = [];
  const count = plural(set.rows.length, 'change');
  const applied = set.rows.filter((row) => row.status === 'applied').length;
  const failed = set.rows.filter((row) => row.status === 'failed');

  if (context.autoApply) {
    lines.push(`Proposal P${set.number} (${count}) was applied automatically (Auto-apply is on): ${applied} applied, ${failed.length} failed.`);
  } else {
    lines.push(`Proposal P${set.number} (${count}) is waiting for the admin, who applies or rejects it in the chat. Nothing has changed yet.`);
  }
  if (failed.length) {
    lines.push('Failed:', ...failed.map((row) => `- ${row.label}: ${row.error ?? 'unknown error'}`));
  }
  const warnings = set.rows.flatMap((row) => row.warnings.map((warning) => `- ${row.label}: ${warning}`));
  if (warnings.length) lines.push('Warnings shown to the admin:', ...warnings);
  if (skipped.length) lines.push('Skipped:', ...skipped.map((note) => `- ${note}`));

  return {
    content: lines.join('\n'),
    summary: context.autoApply
      ? `Applied ${plural(applied, 'change')} (P${set.number})${failed.length ? `, ${failed.length} failed` : ''}`
      : `Proposed ${count} (P${set.number})`,
    proposalId: set.proposalId,
  };
}

function nothingToPropose(skipped: string[]): ToolResult {
  return {
    content: ['Nothing to propose.', ...(skipped.length ? ['Skipped:', ...skipped.map((note) => `- ${note}`)] : [])].join('\n'),
    summary: 'Nothing to change',
    isError: skipped.length > 0,
  };
}

async function propose(
  context: ToolContext,
  tool: string,
  summary: string,
  rows: NewRow[],
  skipped: string[],
): Promise<ToolResult> {
  if (rows.length === 0) return nothingToPropose(skipped);
  const set = await context.propose({ tool, summary, rows });
  return proposalResult(set, skipped, context);
}

function productLabel(product: Pick<ProductRow, 'id' | 'name'>): string {
  return `${product.name} (#${product.id})`;
}

/** Keeps only the keys whose value changes; returns null when nothing changes. */
function diff(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
): { before: Record<string, unknown>; after: Record<string, unknown> } | null {
  const before: Record<string, unknown> = {};
  const after: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next)) {
    if (sameValues({ [key]: current[key] ?? null }, { [key]: value ?? null })) continue;
    before[key] = current[key] ?? null;
    after[key] = value;
  }
  return Object.keys(after).length ? { before, after } : null;
}

const hasPriceText = (text: string) => /\$\s?\d/.test(text);

// ---------------------------------------------------------------------------
// update_products
// ---------------------------------------------------------------------------

type ProductPatch = z.output<typeof productPatch>;

const COMMON_FIELDS = ['name', 'description', 'is_available', 'is_published', 'sort_order'] as const;
const FIELDS_BY_TYPE: Record<ProductType, readonly string[]> = {
  alacarte: [...COMMON_FIELDS, 'price', 'wholesale_price', 'is_popular', 'spicy_level', 'energy', 'ingredients', 'food_content'],
  catering: [...COMMON_FIELDS, 'price', 'unit_price', 'prices', 'serves', 'includes', 'tag', 'note'],
  wholesale: [...COMMON_FIELDS, 'unit_price', 'unit'],
};

const INGREDIENT_TEXT_KEYS = Object.keys(emptyMenuItemIngredient()).filter((key) => key !== 'nutritionalInformation');
const FOOD_CONTENT_KEYS = new Set(Object.keys(emptyFoodContent()));

function plainAmount(value: string, field: string, template: string): string {
  const amount = parsePlainCatalogPriceLabel(value);
  if (amount == null || amount <= 0) {
    throw new ToolInputError(`${field} "${value}" must be a plain amount above zero, such as 22.90.`);
  }
  return formatAmountLike(amount, template.replace(/^\$/, '') || amount.toFixed(2));
}

function mergeIngredients(current: unknown, patch: Record<string, unknown>, warnings: string[]): Record<string, unknown> {
  const merged = parseMenuItemIngredient(current) as MenuItemIngredient & Record<string, unknown>;
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'nutritionalInformation') {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new ToolInputError('ingredients.nutritionalInformation must be an object of nutrients.');
      }
      merged.nutritionalInformation = parseMenuItemIngredient({ nutritionalInformation: value }).nutritionalInformation;
      continue;
    }
    if (!INGREDIENT_TEXT_KEYS.includes(key)) {
      warnings.push(`ingredients.${key} is not a known field and was left out.`);
      continue;
    }
    if (typeof value !== 'string') throw new ToolInputError(`ingredients.${key} must be text.`);
    merged[key] = value;
  }
  const serialized = serializeMenuItemIngredient(merged);
  return isMenuItemIngredientEmpty(serialized) ? {} : (serialized as unknown as Record<string, unknown>);
}

function mergeFoodContent(current: unknown, patch: Record<string, boolean>): Record<string, boolean> {
  const merged = parseFoodContent(current) as unknown as Record<string, boolean>;
  for (const [key, value] of Object.entries(patch)) {
    if (!FOOD_CONTENT_KEYS.has(key)) {
      throw new ToolInputError(`food_content.${key} is not a known flag. Known flags: ${[...FOOD_CONTENT_KEYS].join(', ')}.`);
    }
    merged[key] = value;
  }
  return serializeFoodContent(merged as unknown as ReturnType<typeof parseFoodContent>);
}

/** The new column values for one product, checked for its type. */
function productUpdate(product: ProductRow, patch: ProductPatch, warnings: string[]): Record<string, unknown> {
  const type = product.product_type;
  const allowed = FIELDS_BY_TYPE[type];
  const next: Record<string, unknown> = {};

  for (const [key, raw] of Object.entries(patch)) {
    if (raw === undefined) continue;
    if (!allowed.includes(key)) {
      warnings.push(`${key} is not used by ${TYPE_LABEL[type]} products and was left out.`);
      continue;
    }
    switch (key) {
      case 'name': {
        const name = String(raw).trim();
        next.name = name;
        if (type !== 'wholesale' && name !== product.name) {
          const section = type === 'catering' ? 'catering' : 'menu';
          warnings.push(`The page address stays /${section}/${product.slug?.trim() || product.id}.`);
        }
        break;
      }
      case 'description': {
        const text = String(raw).trim();
        next.description = text;
        if (hasPriceText(text)) warnings.push('The description mentions a price.');
        break;
      }
      case 'price':
        next.price = type === 'alacarte' ? plainAmount(String(raw), 'Price', product.price) : String(raw).trim();
        break;
      case 'unit_price': {
        const text = String(raw).trim();
        if (type === 'catering' && text === '') {
          next.unit_price = '';
          warnings.push('A blank unit price means a custom quote: the pack cannot be paid online.');
        } else if (type === 'catering') {
          const amount = parseCatalogUnitPriceAmount(text);
          if (amount == null || amount <= 0) throw new ToolInputError(`Unit price "${text}" must be an amount such as 95.`);
          next.unit_price = formatAmountLike(amount, product.unit_price.replace(/^\$/, '') || text.replace(/^\$/, ''));
        } else {
          next.unit_price = plainAmount(text, 'Unit price', product.unit_price);
        }
        break;
      }
      case 'wholesale_price': {
        const text = raw == null ? '' : String(raw).trim();
        next.wholesale_price = text ? plainAmount(text, 'Wholesale price', product.wholesale_price ?? '') : null;
        break;
      }
      case 'prices': {
        const list = raw as Array<{ size: string; price: string; serves: string }>;
        for (const tier of list) {
          const amount = parseCatalogUnitPriceAmount(tier.price);
          if (amount == null || amount <= 0) {
            throw new ToolInputError(`Size "${tier.size}" price "${tier.price}" must be an amount such as 95.`);
          }
        }
        next.prices = list.map((tier) => ({ size: tier.size.trim(), price: tier.price.trim(), serves: tier.serves.trim() }));
        break;
      }
      case 'includes':
        next.includes = (raw as string[]).map((item) => item.trim()).filter(Boolean);
        break;
      case 'serves':
      case 'tag':
      case 'unit':
        next[key] = String(raw).trim();
        break;
      case 'note':
        next.note = raw == null ? null : String(raw).trim() || null;
        break;
      case 'ingredients':
        next.ingredients = mergeIngredients(product.ingredients, raw as Record<string, unknown>, warnings);
        warnings.push('Ingredient or allergen text changed: check it is correct before applying.');
        break;
      case 'food_content':
        next.food_content = mergeFoodContent(product.food_content, raw as Record<string, boolean>);
        warnings.push('Dietary or allergen flags changed: check them before applying.');
        break;
      case 'energy':
        next.energy = raw;
        warnings.push('Energy (kJ) changed: check it before applying.');
        break;
      default:
        next[key] = raw;
    }
  }

  if (type === 'catering' && ('price' in next || 'unit_price' in next || 'prices' in next)) {
    const problems = cateringCheckoutProblems({
      price: (next.price as string | undefined) ?? product.price,
      unit_price: (next.unit_price as string | undefined) ?? product.unit_price,
      prices: next.prices ?? product.prices,
    });
    warnings.push(...problems.map((problem) => `Checkout: ${problem}`));
  }
  return next;
}

export async function updateProducts(input: z.output<typeof updateProductsInput>, context: ToolContext): Promise<ToolResult> {
  const products = new Map((await loadProducts(input.changes.map((change) => change.id))).map((p) => [p.id, p]));
  const rows: NewRow[] = [];
  const skipped: string[] = [];

  for (const change of input.changes) {
    const product = products.get(change.id);
    if (!product) {
      skipped.push(`#${change.id}: no such product.`);
      continue;
    }
    const warnings: string[] = [];
    try {
      const next = productUpdate(product, change.set, warnings);
      const changed = diff(product as unknown as Record<string, unknown>, next);
      if (!changed) {
        skipped.push(`${productLabel(product)}: no change${warnings.length ? ` (${warnings.join(' ')})` : ''}.`);
        continue;
      }
      rows.push({
        table: 'products',
        kind: 'update',
        recordId: String(product.id),
        label: productLabel(product),
        before: changed.before,
        after: changed.after,
        warnings,
        revalidateTags: [CACHE_TAG_BY_TYPE[product.product_type]],
      });
    } catch (err) {
      if (!(err instanceof ToolInputError)) throw err;
      skipped.push(`${productLabel(product)}: ${err.message}`);
    }
  }
  return propose(context, 'update_products', input.summary, rows, skipped);
}

// ---------------------------------------------------------------------------
// adjust_prices
// ---------------------------------------------------------------------------

const PRICE_FIELDS_BY_TYPE: Record<ProductType, PriceField[]> = {
  alacarte: ['price', 'wholesale_price'],
  catering: ['price', 'unit_price', 'tiers'],
  wholesale: ['unit_price'],
};

export async function adjustPrices(input: z.output<typeof adjustPricesInput>, context: ToolContext): Promise<ToolResult> {
  const { target } = input;
  const targeted =
    (target.ids?.length ?? 0) > 0 ||
    !!target.product_type ||
    (target.category_ids?.length ?? 0) > 0 ||
    !!target.category_alias?.trim() ||
    !!target.query?.trim();
  if (!targeted) {
    throw new ToolInputError('Say which products: give ids, product_type, category_ids, category_alias or query.');
  }

  const { rows: products, total } = await findProducts(
    { ...target, availability: target.only_available ? 'available' : 'all' },
    { limit: MAX_PRICE_TARGETS + 1, offset: 0 },
  );
  if (total > MAX_PRICE_TARGETS) {
    throw new ToolInputError(
      `${total} products match; the most one proposal can change is ${MAX_PRICE_TARGETS}. Narrow the target or split the job.`,
    );
  }

  const adjustment = { operation: input.operation, value: input.value, rounding: input.rounding };
  const rows: NewRow[] = [];
  const skipped: string[] = [];

  for (const product of products) {
    const usable = PRICE_FIELDS_BY_TYPE[product.product_type];
    const fields = input.fields
      ? input.fields.filter((field) => usable.includes(field))
      : defaultPriceFields(product.product_type);
    if (fields.length === 0) {
      skipped.push(`${productLabel(product)}: none of the chosen price fields apply to ${TYPE_LABEL[product.product_type]} products.`);
      continue;
    }
    try {
      const change = adjustProductPrices(product, adjustment, fields);
      const changed = diff(product as unknown as Record<string, unknown>, change.after);
      if (!changed) {
        skipped.push(`${productLabel(product)}: no price changes${change.warnings.length ? ` (${change.warnings.join(' ')})` : ''}.`);
        continue;
      }
      rows.push({
        table: 'products',
        kind: 'update',
        recordId: String(product.id),
        label: productLabel(product),
        before: changed.before,
        after: changed.after,
        warnings: change.warnings,
        revalidateTags: [CACHE_TAG_BY_TYPE[product.product_type]],
      });
    } catch (err) {
      skipped.push(`${productLabel(product)}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (products.length === 0) skipped.push('No products match the target.');
  return propose(context, 'adjust_prices', input.summary, rows, skipped);
}

// ---------------------------------------------------------------------------
// Options
// ---------------------------------------------------------------------------

const roundCents = (amount: number) => Math.round(amount * 100) / 100;

export async function updateCustomizationOptions(
  input: z.output<typeof updateCustomizationOptionsInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const options = new Map((await loadOptions(input.changes.map((change) => change.option_id))).map((o) => [o.id, o]));
  const { groups } = await loadOptionGroups({ ids: [...new Set([...options.values()].map((o) => o.customization_id))] });
  const groupById = new Map(groups.map((group) => [group.id, group]));
  const rows: NewRow[] = [];
  const skipped: string[] = [];

  for (const change of input.changes) {
    const option = options.get(change.option_id);
    if (!option) {
      skipped.push(`Option #${change.option_id}: not found.`);
      continue;
    }
    const group = groupById.get(option.customization_id);
    const label = `${group?.title ?? 'Option'}: ${option.title} (#${option.id})`;
    const next: Record<string, unknown> = {};
    if (change.title !== undefined) next.title = change.title.trim();
    if (change.price !== undefined) next.price = roundCents(change.price);
    const changed = diff(option as unknown as Record<string, unknown>, next);
    if (!changed) {
      skipped.push(`${label}: no change.`);
      continue;
    }
    rows.push({
      table: 'product_customization_options',
      kind: 'update',
      recordId: String(option.id),
      label,
      before: changed.before,
      after: changed.after,
      warnings: 'price' in changed.after ? [`The new price applies to every product offering "${group?.title ?? 'this group'}".`] : [],
      revalidateTags: [OPTIONS_CACHE_TAG],
    });
  }
  return propose(context, 'update_customization_options', input.summary, rows, skipped);
}

export async function adjustOptionPrices(
  input: z.output<typeof adjustOptionPricesInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const { target } = input;
  if (!target.customization_ids?.length && !target.option_ids?.length) {
    throw new ToolInputError('Give customization_ids (whole groups) or option_ids.');
  }

  const fromGroups = target.customization_ids?.length
    ? await loadOptionGroups({ ids: target.customization_ids, kind: target.kind })
    : { groups: [], options: [] };
  const extra = target.option_ids?.length ? await loadOptions(target.option_ids) : [];
  const options = new Map([...fromGroups.options, ...extra].map((option) => [option.id, option]));

  const { groups } = await loadOptionGroups({ ids: [...new Set([...options.values()].map((o) => o.customization_id))] });
  const groupById = new Map(groups.map((group) => [group.id, group]));

  const adjustment = { operation: input.operation, value: input.value, rounding: input.rounding };
  const rows: NewRow[] = [];
  const skipped: string[] = [];

  for (const option of options.values()) {
    const group = groupById.get(option.customization_id);
    if (target.kind && group?.kind !== target.kind) continue;
    const label = `${group?.title ?? 'Option'}: ${option.title} (#${option.id})`;
    try {
      const price = adjustAmount(option.price, adjustment, { allowZero: true });
      if (Math.abs(price - option.price) < 0.005) {
        skipped.push(`${label}: stays $${option.price.toFixed(2)}.`);
        continue;
      }
      rows.push({
        table: 'product_customization_options',
        kind: 'update',
        recordId: String(option.id),
        label,
        before: { price: option.price },
        after: { price },
        warnings: [],
        revalidateTags: [OPTIONS_CACHE_TAG],
      });
    } catch (err) {
      skipped.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  if (options.size === 0) skipped.push('No options match the target.');
  return propose(context, 'adjust_option_prices', input.summary, rows, skipped);
}

export async function addCustomizationOptions(
  input: z.output<typeof addCustomizationOptionsInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const { groups, options } = await loadOptionGroups({ ids: [input.customization_id] });
  const group = groups[0];
  if (!group) throw new ToolInputError(`Option group #${input.customization_id} does not exist.`);

  const keys = new Set(options.map((option) => option.key));
  const titles = new Set(options.map((option) => option.title.trim().toLowerCase()));
  let sortOrder = options.reduce((max, option) => Math.max(max, option.sort_order), -1);
  const rows: NewRow[] = [];
  const skipped: string[] = [];

  for (const option of input.options) {
    const title = option.title.trim();
    if (titles.has(title.toLowerCase())) {
      skipped.push(`"${title}": the group already has this option.`);
      continue;
    }
    const key = uniqueOptionKey(title, keys);
    keys.add(key);
    titles.add(title.toLowerCase());
    sortOrder += 1;
    rows.push({
      table: 'product_customization_options',
      kind: 'insert',
      recordId: '',
      label: `${group.title}: ${title}`,
      before: null,
      after: { customization_id: group.id, key, title, price: roundCents(option.price), sort_order: sortOrder },
      warnings: [],
      revalidateTags: [OPTIONS_CACHE_TAG],
    });
  }
  return propose(context, 'add_customization_options', input.summary, rows, skipped);
}

// ---------------------------------------------------------------------------
// Categories and option groups of a product
// ---------------------------------------------------------------------------

async function loadOneProduct(id: number): Promise<ProductRow> {
  const [product] = await loadProducts([id]);
  if (!product) throw new ToolInputError(`Product #${id} does not exist.`);
  return product;
}

async function checkCategories(ids: number[], kind: CategoryKind): Promise<Map<number, string>> {
  const { categories } = await loadCategories();
  const byId = new Map(categories.map((category) => [category.id, category]));
  const names = new Map<number, string>();
  for (const id of ids) {
    const category = byId.get(id);
    if (!category) throw new ToolInputError(`Category #${id} does not exist.`);
    if (category.kind !== kind) {
      throw new ToolInputError(`"${category.name}" (#${id}) is a ${category.kind} category; this product needs ${kind} categories.`);
    }
    names.set(id, category.name);
  }
  return names;
}

export async function setProductCategories(
  input: z.output<typeof setProductCategoriesInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const product = await loadOneProduct(input.product_id);
  const ids = [...new Set(input.category_ids)];
  await checkCategories(ids, KIND_BY_TYPE[product.product_type]);
  const primary = input.primary_category_id ?? ids[0];
  if (!ids.includes(primary)) throw new ToolInputError('primary_category_id must be one of category_ids.');

  const before = await readProductCategoryLinks(product.id);
  const after = { category_ids: ids, primary_category_id: primary };
  if (sameLinks(before, after)) return nothingToPropose([`${productLabel(product)} already has these categories.`]);

  return propose(context, 'set_product_categories', input.summary, [
    {
      table: 'product_categories',
      kind: 'categories',
      recordId: String(product.id),
      label: productLabel(product),
      before,
      after,
      warnings: [],
      revalidateTags: [CACHE_TAG_BY_TYPE[product.product_type], CATEGORIES_CACHE_TAG],
    },
  ], []);
}

export async function setProductCustomizations(
  input: z.output<typeof setProductCustomizationsInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const product = await loadOneProduct(input.product_id);
  const ids = [...new Set(input.customization_ids)];
  const kind = KIND_BY_TYPE[product.product_type];
  if (ids.length) {
    const { groups } = await loadOptionGroups({ ids });
    const found = new Map(groups.map((group) => [group.id, group]));
    for (const id of ids) {
      const group = found.get(id);
      if (!group) throw new ToolInputError(`Option group #${id} does not exist.`);
      if (group.kind !== kind) throw new ToolInputError(`"${group.title}" (#${id}) is a ${group.kind} group; this product needs ${kind} groups.`);
    }
  }
  const next = { customization_ids: ids, customizations_disabled: input.disabled };
  const changed = diff(product as unknown as Record<string, unknown>, next);
  if (!changed) return nothingToPropose([`${productLabel(product)} already has these option groups.`]);

  const warnings: string[] = [];
  if (input.disabled) warnings.push('Customers will not be offered any options for this product.');
  else if (ids.length === 0) warnings.push("The product will use its primary category's option groups.");

  return propose(context, 'set_product_customizations', input.summary, [
    {
      table: 'products',
      kind: 'update',
      recordId: String(product.id),
      label: productLabel(product),
      before: changed.before,
      after: changed.after,
      warnings,
      revalidateTags: [CACHE_TAG_BY_TYPE[product.product_type]],
    },
  ], []);
}

const TYPE_BY_KIND: Record<CategoryKind, ProductType> = { menu: 'alacarte', catering: 'catering', wholesale: 'wholesale' };

export async function updateCategories(
  input: z.output<typeof updateCategoriesInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const { categories } = await loadCategories();
  const byId = new Map(categories.map((category) => [category.id, category]));
  const rows: NewRow[] = [];
  const skipped: string[] = [];

  for (const change of input.changes) {
    const category = byId.get(change.id);
    if (!category) {
      skipped.push(`Category #${change.id}: not found.`);
      continue;
    }
    const next: Record<string, unknown> = {};
    if (change.name !== undefined) next.name = change.name.trim();
    if (change.description !== undefined) next.description = change.description.trim();
    if (change.sort_order !== undefined) next.sort_order = change.sort_order;
    const changed = diff(category as unknown as Record<string, unknown>, next);
    const label = `${category.name} (category #${category.id})`;
    if (!changed) {
      skipped.push(`${label}: no change.`);
      continue;
    }
    rows.push({
      table: 'categories',
      kind: 'update',
      recordId: String(category.id),
      label,
      before: changed.before,
      after: changed.after,
      warnings: typeof next.description === 'string' && hasPriceText(next.description) ? ['The description mentions a price.'] : [],
      revalidateTags: [CATEGORIES_CACHE_TAG, CACHE_TAG_BY_TYPE[TYPE_BY_KIND[category.kind]]],
    });
  }
  return propose(context, 'update_categories', input.summary, rows, skipped);
}

// ---------------------------------------------------------------------------
// create_product
// ---------------------------------------------------------------------------

async function uniqueSlug(name: string, type: ProductType): Promise<string> {
  let base = slugFromName(name) || `product-${Date.now()}`;
  // A slug of only digits would read as an item ID in /menu/<id> or /catering/<id>.
  if (/^\d+$/.test(base)) base = `${type}-${base}`;
  const { data, error } = await supabase
    .from('products')
    .select('slug')
    .eq('product_type', type)
    .like('slug', `${base}%`);
  if (error) throw new Error(error.message);
  const taken = new Set((data ?? []).map((row) => String((row as { slug: string }).slug)));
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

async function nextSortOrder(categoryId: number): Promise<number> {
  const { data } = await supabase
    .from('products')
    .select('sort_order')
    .eq('category_id', categoryId)
    .order('sort_order', { ascending: false })
    .limit(1);
  return Number((data?.[0] as { sort_order?: number } | undefined)?.sort_order ?? -1) + 1;
}

export async function createProduct(input: z.output<typeof createProductInput>, context: ToolContext): Promise<ToolResult> {
  const type = input.product_type;
  const categoryIds = [...new Set(input.category_ids)];
  await checkCategories(categoryIds, KIND_BY_TYPE[type]);
  const primary = input.primary_category_id ?? categoryIds[0];
  if (!categoryIds.includes(primary)) throw new ToolInputError('primary_category_id must be one of category_ids.');

  const warnings: string[] = ['Created hidden and unpublished: add a photo and check its options before making it available.'];
  const name = input.name.trim();
  const description = input.description.trim();
  if (hasPriceText(description)) warnings.push('The description mentions a price.');

  const record: Record<string, unknown> = {
    product_type: type,
    name,
    slug: await uniqueSlug(name, type),
    description,
    category_id: primary,
    is_available: false,
    is_published: false,
    sort_order: await nextSortOrder(primary),
    image_urls: {},
  };

  if (type === 'alacarte') {
    const amount = parsePlainCatalogPriceLabel(input.price);
    if (amount == null || amount <= 0) throw new ToolInputError(`Price "${input.price}" must be a plain amount such as 16.90.`);
    record.price = amount.toFixed(2);
    if (input.spicy_level !== undefined) record.spicy_level = input.spicy_level;
  } else {
    record.price = input.price.trim();
    const unit = input.unit_price?.trim() ?? '';
    if (unit) {
      const amount = parseCatalogUnitPriceAmount(unit);
      if (amount == null || amount <= 0) throw new ToolInputError(`Unit price "${unit}" must be an amount such as 95.`);
      record.unit_price = unit.replace(/^\$/, '');
    } else {
      record.unit_price = '';
    }
    const tiers = (input.prices ?? []).map((tier) => ({
      size: tier.size.trim(),
      price: tier.price.trim(),
      serves: tier.serves.trim(),
    }));
    for (const tier of tiers) {
      if (parseCatalogUnitPriceAmount(tier.price) == null) {
        throw new ToolInputError(`Size "${tier.size}" price "${tier.price}" must be an amount such as 95.`);
      }
    }
    record.prices = tiers;
    record.serves = input.serves?.trim() || null;
    record.includes = (input.includes ?? []).map((item) => item.trim()).filter(Boolean);
    const problems = cateringCheckoutProblems({
      price: record.price as string,
      unit_price: record.unit_price as string,
      prices: tiers,
    });
    warnings.push(...problems.map((problem) => `Checkout: ${problem}`));
  }

  const id = await nextProductId(type);
  record.id = id;
  const label = `${name} (new #${id})`;
  const tag = CACHE_TAG_BY_TYPE[type];

  return propose(context, 'create_product', input.summary, [
    { table: 'products', kind: 'insert', recordId: String(id), label, before: null, after: record, warnings, revalidateTags: [tag] },
    {
      table: 'product_categories',
      kind: 'categories',
      recordId: String(id),
      label,
      before: null,
      after: { category_ids: categoryIds, primary_category_id: primary },
      warnings: [],
      revalidateTags: [tag, CATEGORIES_CACHE_TAG],
    },
  ], []);
}

// ---------------------------------------------------------------------------
// generate_product_image
// ---------------------------------------------------------------------------

async function photoUrl(product: ProductRow): Promise<string | null> {
  const url = await absoluteImageUrl(productPreviewUrl(product.image_urls, product.image_url));
  return url?.startsWith('https://') ? url : null;
}

export async function generateProductImage(
  input: z.output<typeof generateProductImageInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const product = await loadOneProduct(input.product_id);
  const references: Array<{ url: string; role: 'current' | 'style' }> = [];
  const notes: string[] = [];

  if (input.use_current_image) {
    const current = await photoUrl(product);
    if (current) references.push({ url: current, role: 'current' });
    else notes.push('The product has no photo to use as a reference.');
  }
  const styleIds = input.style_reference_product_ids.filter((id) => id !== product.id);
  for (const styleProduct of styleIds.length ? await loadProducts(styleIds) : []) {
    const url = await photoUrl(styleProduct);
    if (url) references.push({ url, role: 'style' });
    else notes.push(`${productLabel(styleProduct)} has no photo to use as a style reference.`);
  }

  const image = await generateImage(
    {
      conversationId: context.conversationId,
      scope: context.scope,
      prompt: input.prompt,
      references,
      aspectRatio: input.aspect_ratio,
    },
    context.signal,
  );
  context.reportCost(image.costUsd);

  const slug = product.slug?.trim() || slugFromName(product.name) || `product-${product.id}`;
  const draft = await uploadDraftImage(context, { base64: image.imageBase64, mimeType: image.mimeType }, slug);

  const before: Record<string, unknown> = { image_urls: product.image_urls ?? {} };
  if (product.product_type === 'catering') before.image_url = product.image_url ?? null;

  const set = await context.propose({
    tool: 'generate_product_image',
    summary: `New photo for ${product.name}`,
    rows: [
      {
        table: 'products',
        kind: 'image',
        recordId: String(product.id),
        label: productLabel(product),
        before,
        after: {},
        warnings: ['Drawn by AI: check it looks like the dish as it is served.'],
        revalidateTags: [CACHE_TAG_BY_TYPE[product.product_type]],
        image: {
          draftUrl: draft.url,
          draftPath: draft.path,
          productType: product.product_type,
          slug,
          prompt: input.prompt,
          model: image.model,
        },
      },
    ],
  });

  const result = proposalResult(set, notes, context);
  const preview = await smallJpegBase64(draft.file).catch(() => null);
  const text = [
    `Drew a photo with ${image.model} ($${image.costUsd.toFixed(3)}).`,
    image.text ? `The image model said: ${image.text.slice(0, 300)}` : '',
    String(result.content),
    preview ? 'This is the drawn photo (small copy):' : '',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ...result,
    content: preview
      ? [
          { type: 'text', text },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: preview } },
        ]
      : text,
  };
}
