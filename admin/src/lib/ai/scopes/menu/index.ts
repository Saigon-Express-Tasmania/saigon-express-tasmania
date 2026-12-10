/**
 * The "Menu & products" scope: menu (à la carte), catering packs and add-ons, wholesale
 * products, option surcharges and categories.
 */
import { z } from 'zod';
import { fetchSettingsByKeys } from '@/lib/settings';
import brandBrief from '../../../../../../scripts/blog-brand-brief.md?raw';
import type { AiScope, ToolContext, ToolResult } from '../../types';
import { ToolInputError, loadCategories, loadCategoryMembership, loadOptionGroups } from './data';
import knowledge from './knowledge.md?raw';
import {
  getProducts,
  getRecentChanges,
  listCategories,
  listCustomizations,
  searchProducts,
  viewProductImages,
} from './read-tools';
import {
  addCustomizationOptionsInput,
  adjustOptionPricesInput,
  adjustPricesInput,
  buildMenuTools,
  createProductInput,
  generateProductImageInput,
  getProductsInput,
  getRecentChangesInput,
  listCategoriesInput,
  listCustomizationsInput,
  menuToolSpec,
  searchProductsInput,
  setProductCategoriesInput,
  setProductCustomizationsInput,
  updateCategoriesInput,
  updateCustomizationOptionsInput,
  updateProductsInput,
  viewProductImagesInput,
} from './tools';
import {
  addCustomizationOptions,
  adjustOptionPrices,
  adjustPrices,
  createProduct,
  generateProductImage,
  setProductCategories,
  setProductCustomizations,
  updateCategories,
  updateCustomizationOptions,
  updateProducts,
} from './write-tools';

type Runner = (raw: unknown, context: ToolContext) => Promise<ToolResult>;

/** Checks the input with zod before running the tool (inputs stream in and may be cut short). */
function runner<S extends z.ZodType>(
  schema: S,
  run: (input: z.output<S>, context: ToolContext) => Promise<ToolResult>,
): Runner {
  return async (raw, context) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return {
        content: `The input does not match the tool's schema:\n${z.prettifyError(parsed.error)}`,
        isError: true,
        summary: 'Invalid input',
      };
    }
    return run(parsed.data, context);
  };
}

const RUNNERS: Record<string, Runner> = {
  list_categories: runner(listCategoriesInput, (input) => listCategories(input)),
  search_products: runner(searchProductsInput, (input) => searchProducts(input)),
  get_products: runner(getProductsInput, (input) => getProducts(input)),
  list_customizations: runner(listCustomizationsInput, (input) => listCustomizations(input)),
  view_product_images: runner(viewProductImagesInput, (input) => viewProductImages(input)),
  get_recent_changes: runner(getRecentChangesInput, (input) => getRecentChanges(input)),
  update_products: runner(updateProductsInput, updateProducts),
  adjust_prices: runner(adjustPricesInput, adjustPrices),
  update_customization_options: runner(updateCustomizationOptionsInput, updateCustomizationOptions),
  adjust_option_prices: runner(adjustOptionPricesInput, adjustOptionPrices),
  add_customization_options: runner(addCustomizationOptionsInput, addCustomizationOptions),
  set_product_categories: runner(setProductCategoriesInput, setProductCategories),
  set_product_customizations: runner(setProductCustomizationsInput, setProductCustomizations),
  update_categories: runner(updateCategoriesInput, updateCategories),
  create_product: runner(createProductInput, createProduct),
  generate_product_image: runner(generateProductImageInput, generateProductImage),
};

/** A short, current picture of the catalogue, so the model rarely needs list calls. */
async function buildOverview(): Promise<string> {
  const [{ categories, groups }, membership, options, settings] = await Promise.all([
    loadCategories(),
    loadCategoryMembership(),
    loadOptionGroups(),
    fetchSettingsByKeys(['is_gst_inclusive', 'gst_tax_rate']),
  ]);
  const groupNames = new Map(groups.map((group) => [group.id, group.name]));
  const lines: string[] = [
    `# Live overview (loaded ${new Date().toLocaleString('en-AU', { timeZone: 'Australia/Hobart' })}, Hobart time)`,
    '',
    `GST: prices ${settings.is_gst_inclusive === 'false' ? 'exclude' : 'include'} GST (rate ${settings.gst_tax_rate || '0.1'}).`,
  ];

  for (const kind of ['menu', 'catering', 'wholesale'] as const) {
    const list = categories.filter((category) => category.kind === kind);
    lines.push('', `## ${kind} categories (${list.length})`, 'id | alias | name | group | products (available) | option groups');
    for (const category of list) {
      const products = membership.byCategory.get(category.id) ?? new Set<number>();
      const available = [...products].filter((id) => membership.available.has(id)).length;
      const group = category.category_group_id != null ? (groupNames.get(category.category_group_id) ?? '') : '';
      const optionIds = category.customization_ids.length ? category.customization_ids.map((id) => `#${id}`).join(' ') : '-';
      lines.push(`${category.id} | ${category.alias} | ${category.name} | ${group} | ${products.size} (${available}) | ${optionIds}`);
    }
  }

  lines.push('', '## Option groups', 'id | kind | title | type | options');
  for (const group of options.groups) {
    const count = options.options.filter((option) => option.customization_id === group.id).length;
    lines.push(`${group.id} | ${group.kind} | ${group.title} | ${group.type}${group.required ? ', required' : ''} | ${count}`);
  }
  return lines.join('\n');
}

export const menuScope: AiScope = {
  id: 'menu',
  label: 'Menu & products',
  description: 'Menu, catering packs and add-ons, wholesale products, option prices and categories.',
  examples: [
    'Which menu items have no description or a very short one?',
    'Rewrite the descriptions in the Pho category to match our house style',
    'Raise all catering add-on prices by 5%, rounded to the nearest 10 cents',
    'Add $1 to every option in the protein choice groups',
    'Draw a new photo for the Pork Banh Mi',
  ],
  tools: buildMenuTools(),
  isWriteTool: (name) => menuToolSpec(name)?.write ?? true,
  async buildSystem() {
    const overview = await buildOverview();
    return [
      {
        type: 'text',
        text: knowledge.replace('{{BRAND_BRIEF}}', brandBrief.trim()),
        cache_control: { type: 'ephemeral' },
      },
      { type: 'text', text: overview },
    ];
  },
  async runTool(name, input, context) {
    const run = RUNNERS[name];
    if (!run) return { content: `There is no tool named ${name}.`, isError: true, summary: `Unknown tool ${name}` };
    try {
      return await run(input, context);
    } catch (err) {
      if (context.signal.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: err instanceof ToolInputError ? message : `The tool failed: ${message}`,
        isError: true,
        summary: err instanceof ToolInputError ? message : 'Tool failed',
      };
    }
  },
  describeToolCall(name) {
    return menuToolSpec(name)?.label ?? name;
  },
};
