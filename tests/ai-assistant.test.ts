/**
 * The admin AI assistant's own logic, without any model or database: price arithmetic, the
 * catering checks (against the checkout's code in supabase/functions/_shared), change
 * comparison, tool input schemas and rebuilding a chat from the log.
 *
 * Run with `npm run test:ai`. Only pure admin modules are imported (no "@/" imports, which
 * point at the website here).
 */
import { describe, expect, it } from 'vitest';

import * as adminCatering from '../admin/src/lib/catering-pricing';
import * as checkoutCatering from '../supabase/functions/_shared/catering-catalog-price.ts';
import {
  adjustAmount,
  adjustAmountInLabel,
  adjustProductPrices,
  formatAmountLike,
  percentChange,
  type PriceAdjustment,
} from '../admin/src/lib/ai/scopes/menu/pricing';
import { changedKeys, sameLinks, sameValues } from '../admin/src/lib/ai/compare';
import { itemsFromMessages, proposalNumberIn, visibleUserText, wrapWithNotes } from '../admin/src/lib/ai/chat-items';
import { optionKeyFromTitle, uniqueOptionKey } from '../admin/src/lib/ai/scopes/menu/option-key';
import {
  MENU_TOOL_SPECS,
  adjustPricesInput,
  buildMenuTools,
  generateProductImageInput,
  updateProductsInput,
} from '../admin/src/lib/ai/scopes/menu/tools';

const pct = (value: number, rounding: PriceAdjustment['rounding'] = 'none'): PriceAdjustment => ({
  operation: 'percent',
  value,
  rounding,
});

describe('adjustAmount', () => {
  it('changes by a percentage, an amount or to a set price', () => {
    expect(adjustAmount(20, pct(10))).toBe(22);
    expect(adjustAmount(20, { operation: 'amount', value: 1.5, rounding: 'none' })).toBe(21.5);
    expect(adjustAmount(20, { operation: 'amount', value: -2, rounding: 'none' })).toBe(18);
    expect(adjustAmount(20, { operation: 'set', value: 15.9, rounding: 'none' })).toBe(15.9);
  });

  it('rounds to the chosen step', () => {
    expect(adjustAmount(10, pct(3.3, '0.05'))).toBe(10.35);
    expect(adjustAmount(10, pct(3.3, '0.10'))).toBe(10.3);
    expect(adjustAmount(10, pct(3.3, '0.50'))).toBe(10.5);
    expect(adjustAmount(10, pct(3.3, '1.00'))).toBe(10);
  });

  it('rounds to the nearest price ending in .90 or .95', () => {
    expect(adjustAmount(22.9, pct(5, 'ends_90'))).toBe(23.9); // 24.05 → 23.90
    expect(adjustAmount(22.9, pct(10, 'ends_90'))).toBe(24.9); // 25.19 → 24.90
    expect(adjustAmount(12, pct(0, 'ends_95'))).toBe(11.95);
    expect(adjustAmount(0.5, { operation: 'set', value: 0.5, rounding: 'ends_90' })).toBe(0.9);
  });

  it('never makes a product price zero or negative', () => {
    expect(() => adjustAmount(5, { operation: 'amount', value: -5, rounding: 'none' })).toThrow();
    expect(() => adjustAmount(5, { operation: 'amount', value: -6, rounding: 'none' })).toThrow();
    expect(adjustAmount(5, { operation: 'amount', value: -5, rounding: 'none' }, { allowZero: true })).toBe(0);
  });

  it('keeps a free option free under a percentage change', () => {
    expect(adjustAmount(0, pct(10), { allowZero: true })).toBe(0);
    expect(adjustAmount(0, { operation: 'amount', value: 1, rounding: 'none' }, { allowZero: true })).toBe(1);
  });
});

describe('formatting prices like the existing text', () => {
  it('keeps the dollar sign and whole-dollar style', () => {
    expect(formatAmountLike(330, '$315')).toBe('$330');
    expect(formatAmountLike(330, '315')).toBe('330');
    expect(formatAmountLike(23.9, '22.90')).toBe('23.90');
    expect(formatAmountLike(24, '22.90')).toBe('24.00');
    expect(formatAmountLike(16.5, '16')).toBe('16.50');
  });

  it('changes the one amount inside a label', () => {
    expect(adjustAmountInLabel('From $8.50/person', pct(10))?.label).toBe('From $9.35/person');
    expect(adjustAmountInLabel('$10 to $20', pct(10))).toBeNull();
    expect(adjustAmountInLabel('Get a quote', pct(10))).toBeNull();
  });

  it('describes a change as a percentage', () => {
    expect(percentChange(20, 21)).toBe('+5.0%');
    expect(percentChange(20, 18)).toBe('-10.0%');
    expect(percentChange(0, 0)).toBe('0%');
  });
});

describe('adjustProductPrices', () => {
  it('changes an à la carte menu price', () => {
    const change = adjustProductPrices(
      { product_type: 'alacarte', price: '22.90', unit_price: '', wholesale_price: null, prices: [] },
      pct(5, 'ends_90'),
    );
    expect(change.after).toEqual({ price: '23.90' });
    expect(change.warnings).toEqual([]);
  });

  it('keeps a catering pack consistent for checkout', () => {
    const row = {
      product_type: 'catering' as const,
      price: '$95',
      unit_price: '95',
      wholesale_price: null,
      prices: [
        { size: 'Small', price: '95', serves: '7' },
        { size: 'Large', price: '$180', serves: '14' },
      ],
    };
    const change = adjustProductPrices(row, pct(10, '1.00'));
    expect(change.after).toEqual({
      unit_price: '105',
      price: '$105',
      prices: [
        { size: 'Small', price: '105', serves: '7' },
        { size: 'Large', price: '$198', serves: '14' },
      ],
    });
    expect(change.warnings).toEqual([]);
    const merged = { ...row, ...change.after };
    expect(checkoutCatering.resolveCateringCatalogUnitPrice(merged)).toBe(105);
    expect(checkoutCatering.resolveCateringCatalogUnitPrice(merged, { variantLabel: 'Large' })).toBe(198);
  });

  it('warns about labels that are not plain amounts and packs that need a quote', () => {
    const change = adjustProductPrices(
      { product_type: 'catering', price: 'From $8.50/person', unit_price: '', wholesale_price: null, prices: [] },
      pct(10),
    );
    expect(change.after).toEqual({ price: 'From $9.35/person' });
    expect(change.warnings.some((w) => w.includes('not a plain amount'))).toBe(true);
    expect(change.warnings.some((w) => w.startsWith('Checkout:'))).toBe(true);
  });

  it('changes only the chosen fields', () => {
    const change = adjustProductPrices(
      { product_type: 'catering', price: '$95', unit_price: '95', wholesale_price: null, prices: [] },
      pct(10),
      ['unit_price'],
    );
    expect(change.after).toEqual({ unit_price: '104.50' });
    expect(change.warnings.some((w) => w.includes('disagree'))).toBe(true);
  });

  it('changes a wholesale unit price', () => {
    const change = adjustProductPrices(
      { product_type: 'wholesale', price: '', unit_price: '18.50', wholesale_price: null, prices: [] },
      { operation: 'amount', value: 1, rounding: 'none' },
    );
    expect(change.after).toEqual({ unit_price: '19.50' });
  });
});

describe('catering price checks match the checkout', () => {
  const rows = [
    { price: '$95', unit_price: '95', prices: [] },
    { price: '95', unit_price: '', prices: [] },
    { price: 'From $8.50/person', unit_price: '', prices: [] },
    { price: 'Get a quote', unit_price: null, prices: [{ size: 'Small', price: '$60' }] },
    { price: '$ 115.50', unit_price: '$115.50', prices: [{ size: 'S', price: 'TBC' }] },
    { price: '', unit_price: 'abc', prices: null },
  ];
  const labels = ['$95', '95', '$ 12.5', 'From $8', '0', '', '12.345', 'Free'];

  it('parses prices the same way', () => {
    for (const label of labels) {
      expect(adminCatering.parsePlainCatalogPriceLabel(label)).toBe(checkoutCatering.parsePlainCatalogPriceLabel(label));
      expect(adminCatering.parseCatalogUnitPriceAmount(label)).toBe(checkoutCatering.parseCatalogUnitPriceAmount(label));
    }
  });

  it('resolves the same amount for every row and size', () => {
    for (const row of rows) {
      expect(adminCatering.resolveCateringCatalogUnitPrice(row)).toBe(checkoutCatering.resolveCateringCatalogUnitPrice(row));
      for (const variantLabel of ['Small', 'S', 'Missing']) {
        expect(adminCatering.resolveCateringCatalogUnitPrice(row, { variantLabel })).toBe(
          checkoutCatering.resolveCateringCatalogUnitPrice(row, { variantLabel }),
        );
      }
    }
  });

  it('reports problems only for rows checkout cannot price', () => {
    expect(adminCatering.cateringCheckoutProblems(rows[0])).toEqual([]);
    expect(adminCatering.cateringCheckoutProblems(rows[2])).toHaveLength(1);
    expect(adminCatering.cateringCheckoutProblems(rows[4])).toHaveLength(1);
    expect(adminCatering.cateringCheckoutProblems({ price: '$100', unit_price: '95', prices: [] })[0]).toContain(
      'disagree',
    );
  });
});

describe('comparing stored values', () => {
  it('treats numeric strings, null and key order sensibly', () => {
    expect(sameValues({ price: '10.00' }, { price: 10 })).toBe(true);
    expect(sameValues({ note: null }, { note: undefined })).toBe(true);
    expect(sameValues({ prices: [{ a: 1, b: 2 }] }, { prices: [{ b: 2, a: 1 }] })).toBe(true);
    expect(sameValues({ price: '22.90' }, { price: '23.90' })).toBe(false);
    expect(sameValues({ name: 'A', price: '1' }, { price: '1' })).toBe(true);
  });

  it('detects a record changed since the proposal', () => {
    const before = { price: '22.90', description: 'Old' };
    const current = { price: '24.90', description: 'Old' };
    expect(sameValues(current, before)).toBe(false);
  });

  it('compares category links as sets', () => {
    expect(sameLinks({ category_ids: [3, 1], primary_category_id: 1 }, { category_ids: [1, 3], primary_category_id: 1 })).toBe(true);
    expect(sameLinks({ category_ids: [1, 3], primary_category_id: 3 }, { category_ids: [1, 3], primary_category_id: 1 })).toBe(false);
  });

  it('lists the fields a row changes', () => {
    expect(changedKeys({ before: { price: '1', name: 'A' }, after: { price: '2', name: 'A' } })).toEqual(['price']);
    expect(changedKeys({ before: null, after: { name: 'New' } })).toEqual(['name']);
  });
});

describe('option keys', () => {
  it('follows the Customizations page rule', () => {
    expect(optionKeyFromTitle('Extra Beef')).toBe('extra_beef');
    expect(optionKeyFromTitle('Đậu hũ (tofu)')).toBe('dau_hu_tofu');
    expect(optionKeyFromTitle('2x Egg')).toBe('x_egg');
    expect(uniqueOptionKey('Extra Beef', new Set(['extra_beef', 'extra_beef_2']))).toBe('extra_beef_3');
    expect(uniqueOptionKey('!!!', new Set())).toBe('option');
  });
});

describe('tool definitions', () => {
  it('sends a valid JSON schema for every tool', () => {
    const tools = buildMenuTools();
    expect(tools).toHaveLength(MENU_TOOL_SPECS.length);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.input_schema.type).toBe('object');
      expect(tool.input_schema).not.toHaveProperty('$schema');
      expect(tool.eager_input_streaming).toBe(true);
      expect(tool.description.length).toBeGreaterThan(20);
    }
  });

  it('checks inputs before a tool runs', () => {
    expect(
      updateProductsInput.safeParse({ summary: 'Fix price', changes: [{ id: 390001, set: { price: '22.90' } }] }).success,
    ).toBe(true);
    expect(updateProductsInput.safeParse({ summary: 'Fix price', changes: [{ id: 390001, set: { price: 22.9 } }] }).success).toBe(
      false,
    );
    expect(updateProductsInput.safeParse({ summary: 'x', changes: [] }).success).toBe(false);

    const adjust = adjustPricesInput.parse({
      summary: 'Raise add-ons',
      target: { category_alias: 'add-ons' },
      operation: 'percent',
      value: 5,
    });
    expect(adjust.rounding).toBe('none');
    expect(adjust.target.only_available).toBe(false);

    const image = generateProductImageInput.parse({ product_id: 390001, prompt: 'A bowl of pho on a wooden table, 45 degrees' });
    expect(image).toMatchObject({ use_current_image: true, style_reference_product_ids: [], aspect_ratio: '1:1' });
  });

  it('rejects a truncated input', () => {
    // An input cut off mid-stream parses as a partial object; zod must refuse it.
    expect(adjustPricesInput.safeParse({ summary: 'Raise add-ons', target: {} }).success).toBe(false);
  });
});

describe('rebuilding a chat from the log', () => {
  it('hides the proposal notes from the admin', () => {
    const text = wrapWithNotes('Now do the drinks', ['P1 (adjust_prices): the admin applied 3 changes.']);
    expect(text.startsWith('<proposal_updates>')).toBe(true);
    expect(visibleUserText(text)).toBe('Now do the drinks');
    expect(wrapWithNotes('Hi', [])).toBe('Hi');
  });

  it('turns messages into chat items with linked proposals', () => {
    const items = itemsFromMessages(
      [
        { role: 'user', content: 'Raise add-ons 5%' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'Find the add-ons first', signature: 'x' },
            { type: 'text', text: 'Raising them now.' },
            { type: 'tool_use', id: 'tu_1', name: 'adjust_prices', input: {} },
          ],
        },
        {
          role: 'user',
          content: [{ type: 'tool_result', tool_use_id: 'tu_1', content: 'Proposal P1 (3 changes) is waiting for the admin.' }],
        },
        { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] },
      ],
      (name) => `Label for ${name}`,
      new Map([[1, 'proposal-uuid']]),
    );
    expect(items.map((item) => item.kind)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    const tool = items[2];
    expect(tool.kind === 'tool' && tool.status).toBe('done');
    expect(tool.kind === 'tool' && tool.proposalId).toBe('proposal-uuid');
    expect(tool.kind === 'tool' && tool.label).toBe('Label for adjust_prices');
    expect(proposalNumberIn('Proposal P12 (1 change)')).toBe(12);
  });

  it('marks tool calls with no result as stopped', () => {
    const items = itemsFromMessages(
      [{ role: 'assistant', content: [{ type: 'tool_use', id: 'tu_9', name: 'get_products', input: {} }] }],
      (name) => name,
      new Map(),
    );
    expect(items[0].kind === 'tool' && items[0].status).toBe('error');
  });
});
