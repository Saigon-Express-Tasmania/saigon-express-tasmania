/**
 * Tools of the "Menu & products" scope: zod schemas (checked before a tool runs) and the JSON
 * schemas sent to Claude, built from the same zod definitions so they cannot drift apart.
 *
 * Pure module apart from zod, so tests can load it directly.
 */
import { z } from 'zod';
import { PRICE_FIELDS, PRICE_OPERATIONS, ROUNDINGS } from './pricing';

const id = z.number().int().positive();
const productType = z.enum(['alacarte', 'catering', 'wholesale']);
const categoryKind = z.enum(['menu', 'catering', 'wholesale']);
const summary = z
  .string()
  .min(3)
  .max(240)
  .describe('One line for the admin: what this proposal changes and why.');

const tierPrice = z.object({
  size: z.string().min(1).max(120),
  price: z.string().min(1).max(20).describe('A plain amount such as "95" or "$95".'),
  serves: z.string().max(120),
});

const priceOperation = z
  .enum(PRICE_OPERATIONS)
  .describe('"percent": change by value %. "amount": add value dollars (negative to lower). "set": make every price exactly value dollars.');
const priceValue = z
  .number()
  .min(-1000)
  .max(10000)
  .describe('For "percent", 5 means +5% and -10 means -10%. For "amount" and "set", dollars.');
const rounding = z
  .enum(ROUNDINGS)
  .default('none')
  .describe('Round each new price: "none" (to the cent), to the nearest 0.05 / 0.10 / 0.50 / 1.00, or to the nearest price ending in .90 / .95.');

// ---------------------------------------------------------------------------
// Read tools
// ---------------------------------------------------------------------------

export const listCategoriesInput = z.object({
  kind: categoryKind.optional().describe('Only categories of this kind.'),
});

export const searchProductsInput = z.object({
  product_type: productType.optional(),
  category_ids: z.array(id).max(50).optional().describe('Products in any of these categories (primary or not).'),
  category_alias: z.string().max(80).optional().describe('Products in the category with this alias, e.g. "add-ons".'),
  query: z.string().max(100).optional().describe('Text to find in the name or description.'),
  ids: z.array(id).max(200).optional(),
  availability: z.enum(['available', 'hidden', 'all']).default('all'),
  include_description: z.boolean().default(false).describe('Include each description (longer results).'),
  limit: z.number().int().min(1).max(200).default(100),
  offset: z.number().int().min(0).default(0),
});

export const getProductsInput = z.object({
  ids: z.array(id).min(1).max(30),
});

export const listCustomizationsInput = z.object({
  kind: categoryKind.optional().describe('Only option groups of this kind.'),
});

export const viewProductImagesInput = z.object({
  ids: z.array(id).min(1).max(5),
});

export const getRecentChangesInput = z.object({
  product_id: id.optional().describe('Only changes to this product.'),
  limit: z.number().int().min(1).max(50).default(20),
});

// ---------------------------------------------------------------------------
// Write tools
// ---------------------------------------------------------------------------

export const productPatch = z
  .object({
    name: z.string().min(1).max(120).optional(),
    description: z.string().max(1000).optional(),
    price: z.string().max(60).optional().describe('À la carte: a bare amount like "22.90". Catering: the price label.'),
    unit_price: z.string().max(20).optional().describe('Catering and wholesale: a bare amount like "95", or "" for a custom quote (catering).'),
    wholesale_price: z.string().max(20).nullable().optional(),
    prices: z.array(tierPrice).max(12).optional().describe('Catering size tiers; replaces the whole list.'),
    serves: z.string().max(120).optional(),
    includes: z.array(z.string().min(1).max(200)).max(30).optional().describe('Catering: replaces the whole list.'),
    tag: z.string().max(40).optional(),
    note: z.string().max(500).nullable().optional(),
    unit: z.string().max(60).optional().describe('Wholesale pack, e.g. "bag 20 pcs".'),
    is_available: z.boolean().optional(),
    is_published: z.boolean().optional(),
    is_popular: z.boolean().optional(),
    spicy_level: z.number().int().min(0).max(5).optional(),
    energy: z.number().int().min(0).max(20000).optional().describe('kJ per serve.'),
    sort_order: z.number().int().min(-100000).max(100000).optional(),
    ingredients: z
      .record(z.string(), z.unknown())
      .optional()
      .describe('À la carte: keys to replace inside the ingredients JSON (others are kept).'),
    food_content: z
      .record(z.string(), z.boolean())
      .optional()
      .describe('À la carte: flags to set, e.g. {"contains_peanuts": true}; others are kept.'),
  })
  .describe('Only the fields to change.');

export const updateProductsInput = z.object({
  summary,
  changes: z.array(z.object({ id, set: productPatch })).min(1).max(20),
});

export const adjustPricesInput = z.object({
  summary,
  target: z
    .object({
      ids: z.array(id).max(300).optional(),
      product_type: productType.optional(),
      category_ids: z.array(id).max(50).optional(),
      category_alias: z.string().max(80).optional().describe('e.g. "add-ons" for catering add-ons.'),
      query: z.string().max(100).optional(),
      only_available: z.boolean().default(false),
    })
    .describe('Which products. Filters combine (all must match); give at least one of ids, product_type, category_ids, category_alias or query.'),
  operation: priceOperation,
  value: priceValue,
  rounding,
  fields: z
    .array(z.enum(PRICE_FIELDS))
    .min(1)
    .optional()
    .describe('Which prices to change. Defaults: à la carte "price"; catering "price", "unit_price" and "tiers" together (keeps checkout consistent); wholesale "unit_price".'),
});

export const updateCustomizationOptionsInput = z.object({
  summary,
  changes: z
    .array(
      z.object({
        option_id: id,
        title: z.string().min(1).max(120).optional(),
        price: z.number().min(0).max(1000).optional().describe('Surcharge in dollars.'),
      }),
    )
    .min(1)
    .max(50),
});

export const adjustOptionPricesInput = z.object({
  summary,
  target: z
    .object({
      customization_ids: z.array(id).max(50).optional().describe('Every option in these groups.'),
      option_ids: z.array(id).max(200).optional(),
      kind: categoryKind.optional(),
    })
    .describe('Give customization_ids or option_ids; kind narrows them.'),
  operation: priceOperation,
  value: priceValue,
  rounding,
});

export const addCustomizationOptionsInput = z.object({
  summary,
  customization_id: id,
  options: z
    .array(
      z.object({
        title: z.string().min(1).max(120),
        price: z.number().min(0).max(1000).default(0),
      }),
    )
    .min(1)
    .max(20),
});

export const setProductCategoriesInput = z.object({
  summary,
  product_id: id,
  category_ids: z.array(id).min(1).max(10).describe('The full new list; replaces the current links.'),
  primary_category_id: id.optional().describe('Defaults to the first id.'),
});

export const setProductCustomizationsInput = z.object({
  summary,
  product_id: id,
  customization_ids: z
    .array(id)
    .max(20)
    .describe('Option groups for this product, replacing its category\'s. [] means "use the category\'s groups".'),
  disabled: z.boolean().default(false).describe('true: no options at all for this product.'),
});

export const updateCategoriesInput = z.object({
  summary,
  changes: z
    .array(
      z.object({
        id,
        name: z.string().min(1).max(120).optional(),
        description: z.string().max(1000).optional(),
        sort_order: z.number().int().min(-100000).max(100000).optional(),
      }),
    )
    .min(1)
    .max(30),
});

export const createProductInput = z.object({
  summary,
  product_type: z.enum(['alacarte', 'catering']),
  name: z.string().min(1).max(120),
  description: z.string().max(1000),
  price: z.string().max(60).describe('À la carte: a bare amount like "16.90". Catering: the price label, e.g. "$95".'),
  unit_price: z.string().max(20).optional().describe('Catering: the amount checkout charges, e.g. "95". Leave out for a custom quote.'),
  prices: z.array(tierPrice).max(12).optional(),
  serves: z.string().max(120).optional(),
  includes: z.array(z.string().min(1).max(200)).max(30).optional(),
  spicy_level: z.number().int().min(0).max(5).optional(),
  category_ids: z.array(id).min(1).max(10),
  primary_category_id: id.optional(),
});

export const generateProductImageInput = z.object({
  product_id: id,
  prompt: z
    .string()
    .min(20)
    .max(3000)
    .describe('A photo brief: the dish and what is visibly in it, serving dish, angle, light, background. Food only: no text, logo, price, people or hands.'),
  use_current_image: z
    .boolean()
    .default(true)
    .describe('Send the current photo so the drawn dish stays the same. Ignored when the product has no photo.'),
  style_reference_product_ids: z
    .array(id)
    .max(2)
    .default([])
    .describe('Products whose photos show the look to match (lighting, background, plating).'),
  aspect_ratio: z.enum(['1:1', '4:3', '3:4', '4:5', '16:9']).default('1:1'),
});

// ---------------------------------------------------------------------------
// Definitions sent to Claude
// ---------------------------------------------------------------------------

type ToolSpec = {
  name: string;
  description: string;
  schema: z.ZodType;
  write: boolean;
  /** Shown in the chat while the tool runs. */
  label: string;
};

export const MENU_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'list_categories',
    description: 'List categories (id, kind, alias, name, group, number of products). Use it to find category ids and aliases.',
    schema: listCategoriesInput,
    write: false,
    label: 'Listing categories',
  },
  {
    name: 'search_products',
    description:
      'Find products by type, category, text or ids. Returns compact rows with prices and availability (and descriptions when asked), plus the total count. Page with offset when total is larger than the rows returned.',
    schema: searchProductsInput,
    write: false,
    label: 'Searching products',
  },
  {
    name: 'get_products',
    description:
      'Every editable field of up to 30 products: description, all prices and size tiers, includes, ingredients, food_content flags, option groups, categories and a photo URL.',
    schema: getProductsInput,
    write: false,
    label: 'Reading products',
  },
  {
    name: 'list_customizations',
    description: 'List option groups (customizations) with their options, option ids and surcharge prices.',
    schema: listCustomizationsInput,
    write: false,
    label: 'Listing options',
  },
  {
    name: 'view_product_images',
    description: 'Look at the current photos of up to 5 products, e.g. before writing a description or a photo brief.',
    schema: viewProductImagesInput,
    write: false,
    label: 'Looking at photos',
  },
  {
    name: 'get_recent_changes',
    description: 'Changes the assistant has proposed or made recently (all, or for one product), with their status.',
    schema: getRecentChangesInput,
    write: false,
    label: 'Reading the change log',
  },
  {
    name: 'update_products',
    description:
      'Propose edits to up to 20 products: descriptions, names, prices you were given exactly, size tiers, includes, availability and other fields. Only the fields in `set` change. For calculated price changes use adjust_prices instead.',
    schema: updateProductsInput,
    write: true,
    label: 'Preparing product changes',
  },
  {
    name: 'adjust_prices',
    description:
      'Propose a calculated price change (percentage, amount or fixed price, with rounding) for many products at once. The new prices are computed in code and catering packs are kept valid for checkout. Rows that would not change are skipped.',
    schema: adjustPricesInput,
    write: true,
    label: 'Working out new prices',
  },
  {
    name: 'update_customization_options',
    description: 'Propose new titles or exact surcharge prices for options. A changed price applies to every product using the option group.',
    schema: updateCustomizationOptionsInput,
    write: true,
    label: 'Preparing option changes',
  },
  {
    name: 'adjust_option_prices',
    description: 'Propose a calculated change (percentage, amount or fixed price, with rounding) to option surcharges. Free options stay free under a percentage change.',
    schema: adjustOptionPricesInput,
    write: true,
    label: 'Working out option prices',
  },
  {
    name: 'add_customization_options',
    description: 'Propose new options in an existing option group.',
    schema: addCustomizationOptionsInput,
    write: true,
    label: 'Preparing new options',
  },
  {
    name: 'set_product_categories',
    description: "Propose a product's full list of categories and its primary category. Categories must be of the product's kind.",
    schema: setProductCategoriesInput,
    write: true,
    label: 'Preparing category links',
  },
  {
    name: 'set_product_customizations',
    description: "Propose which option groups a product offers (replacing its category's groups), or switch options off for it.",
    schema: setProductCustomizationsInput,
    write: true,
    label: 'Preparing option groups',
  },
  {
    name: 'update_categories',
    description: 'Propose new names, descriptions or sort orders for categories. Never changes a category alias.',
    schema: updateCategoriesInput,
    write: true,
    label: 'Preparing category changes',
  },
  {
    name: 'create_product',
    description:
      'Propose a new à la carte or catering product. It is created hidden and unpublished, so the admin can finish it (photo, options) before it goes live.',
    schema: createProductInput,
    write: true,
    label: 'Preparing a new product',
  },
  {
    name: 'generate_product_image',
    description:
      "Draw a new product photo with Gemini (costs about $0.05–0.13 per photo) and show it to the admin as a proposal. Takes up to a minute. Draw one photo per call and wait for the admin's view before drawing many.",
    schema: generateProductImageInput,
    write: true,
    label: 'Drawing a photo',
  },
];

function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function buildMenuTools() {
  return MENU_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    input_schema: inputSchema(spec.schema) as { type: 'object'; [key: string]: unknown },
    // Streamed requests: inputs arrive as they are written. Each input is checked with zod
    // before the tool runs, which this setting requires.
    eager_input_streaming: true,
  }));
}

export function menuToolSpec(name: string): ToolSpec | undefined {
  return MENU_TOOL_SPECS.find((spec) => spec.name === name);
}
