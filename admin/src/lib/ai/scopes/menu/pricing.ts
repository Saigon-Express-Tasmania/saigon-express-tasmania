/**
 * Price arithmetic for the AI assistant's bulk price tools. The model only says what to do
 * ("+5%, round to .90"); this code works out every new price, so no number is ever made up.
 *
 * Prices in `products` are text in AUD dollars ("22.90", "$315", "From $8.50/person"); option
 * surcharges are numeric. Work is done in whole cents to avoid floating-point drift.
 *
 * Pure module (no app imports), so tests can load it directly.
 */
import {
  cateringCheckoutProblems,
  parseCatalogUnitPriceAmount,
  parsePlainCatalogPriceLabel,
} from '../../../catering-pricing';

export const PRICE_OPERATIONS = ['percent', 'amount', 'set'] as const;
export type PriceOperation = (typeof PRICE_OPERATIONS)[number];

export const ROUNDINGS = ['none', '0.05', '0.10', '0.50', '1.00', 'ends_90', 'ends_95'] as const;
export type Rounding = (typeof ROUNDINGS)[number];

export const PRICE_FIELDS = ['price', 'unit_price', 'tiers', 'wholesale_price'] as const;
export type PriceField = (typeof PRICE_FIELDS)[number];

export type ProductType = 'alacarte' | 'catering' | 'wholesale';

export type PriceAdjustment = {
  operation: PriceOperation;
  value: number;
  rounding: Rounding;
};

const toCents = (amount: number) => Math.round(amount * 100);

function roundCents(cents: number, rounding: Rounding): number {
  switch (rounding) {
    case 'none':
      return cents;
    case '0.05':
      return Math.round(cents / 5) * 5;
    case '0.10':
      return Math.round(cents / 10) * 10;
    case '0.50':
      return Math.round(cents / 50) * 50;
    case '1.00':
      return Math.round(cents / 100) * 100;
    case 'ends_90':
    case 'ends_95': {
      const ending = rounding === 'ends_90' ? 90 : 95;
      // The nearest price ending in .90 / .95: this dollar's or the one below.
      const dollars = Math.floor(cents / 100);
      const up = dollars * 100 + ending;
      const down = (dollars - 1) * 100 + ending;
      const nearest = Math.abs(up - cents) <= Math.abs(cents - down) ? up : down;
      return nearest > 0 ? nearest : up;
    }
  }
}

/**
 * The new amount for one price. `allowZero` is for option surcharges, which may be free; product
 * prices must stay above zero.
 */
export function adjustAmount(
  current: number,
  adjustment: PriceAdjustment,
  options: { allowZero?: boolean } = {},
): number {
  let cents: number;
  switch (adjustment.operation) {
    case 'percent':
      cents = toCents(current * (1 + adjustment.value / 100));
      break;
    case 'amount':
      cents = toCents(current) + toCents(adjustment.value);
      break;
    case 'set':
      cents = toCents(adjustment.value);
      break;
  }

  // A free option stays free when prices go up or down by a percentage.
  if (adjustment.operation === 'percent' && current === 0) return 0;

  cents = roundCents(cents, adjustment.rounding);
  if (cents < 0 || (cents === 0 && !options.allowZero)) {
    throw new Error(
      `The new price would be $${(cents / 100).toFixed(2)}, which is not allowed.`,
    );
  }
  return cents / 100;
}

/**
 * Writes an amount the way the existing text was written: keeps a leading "$", and keeps
 * whole-dollar prices whole ("315" → "330") unless the new amount has cents.
 */
export function formatAmountLike(amount: number, template: string): string {
  const trimmed = template.trim();
  const dollar = trimmed.startsWith('$') ? '$' : '';
  const hadCents = /\.\d/.test(trimmed);
  const text = hadCents || !Number.isInteger(amount) ? amount.toFixed(2) : String(amount);
  return `${dollar}${text}`;
}

/** Changes the one dollar amount inside a label such as "From $8.50/person". */
export function adjustAmountInLabel(
  label: string,
  adjustment: PriceAdjustment,
): { label: string; from: number; to: number } | null {
  const matches = [...label.matchAll(/\$\s*(\d+(?:\.\d{1,2})?)/g)];
  if (matches.length !== 1) return null;
  const match = matches[0];
  const from = Number(match[1]);
  const to = adjustAmount(from, adjustment);
  const replacement = `$${formatAmountLike(to, match[1])}`;
  const start = match.index ?? 0;
  return {
    label: label.slice(0, start) + replacement + label.slice(start + match[0].length),
    from,
    to,
  };
}

export type ProductPriceRow = {
  product_type: ProductType;
  price: string | null;
  unit_price: string | null;
  wholesale_price: string | null;
  prices: unknown;
};

export type TierPrice = { size: string; price: string; serves: string };

export type PriceChange = {
  after: Partial<{ price: string; unit_price: string; wholesale_price: string; prices: TierPrice[] }>;
  warnings: string[];
};

export function defaultPriceFields(productType: ProductType): PriceField[] {
  switch (productType) {
    case 'alacarte':
      return ['price'];
    case 'catering':
      return ['price', 'unit_price', 'tiers'];
    case 'wholesale':
      return ['unit_price'];
  }
}

function readTiers(value: unknown): TierPrice[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => {
    const row = (item ?? {}) as Record<string, unknown>;
    return {
      size: String(row.size ?? ''),
      price: String(row.price ?? ''),
      serves: String(row.serves ?? ''),
    };
  });
}

/** A bare amount: "22.90", "$315", "315". */
function bareAmount(value: string | null | undefined): number | null {
  return parsePlainCatalogPriceLabel(value);
}

/**
 * New prices for one product. Only fields that hold a readable amount change; anything else is
 * left alone with a warning. Catering rows are checked the way checkout checks them.
 */
export function adjustProductPrices(
  row: ProductPriceRow,
  adjustment: PriceAdjustment,
  fields: PriceField[] = defaultPriceFields(row.product_type),
): PriceChange {
  const after: PriceChange['after'] = {};
  const warnings: string[] = [];
  const wanted = new Set(fields);

  // unit_price first: for catering, a bare price label that matched it follows it exactly.
  let newUnit: number | null = null;
  const oldUnit = parseCatalogUnitPriceAmount(row.unit_price);
  if (wanted.has('unit_price') && row.product_type !== 'alacarte') {
    if (oldUnit != null) {
      newUnit = adjustAmount(oldUnit, adjustment);
      after.unit_price = formatAmountLike(newUnit, row.unit_price ?? '');
    } else if (row.unit_price?.trim()) {
      warnings.push(`Unit price "${row.unit_price}" has no amount to change.`);
    }
  }

  if (wanted.has('price')) {
    const label = row.price ?? '';
    const oldLabel = bareAmount(label);
    if (oldLabel != null) {
      const followUnit = newUnit != null && oldUnit != null && Math.abs(oldLabel - oldUnit) < 0.005;
      const next = followUnit ? (newUnit as number) : adjustAmount(oldLabel, adjustment);
      after.price = formatAmountLike(next, label);
    } else if (label.trim()) {
      const inLabel = adjustAmountInLabel(label, adjustment);
      if (inLabel) {
        after.price = inLabel.label;
        warnings.push(`Price label "${label}" is not a plain amount; check the new wording.`);
      } else {
        warnings.push(`Price label "${label}" has no single amount to change.`);
      }
    }
  }

  if (wanted.has('wholesale_price') && row.wholesale_price?.trim()) {
    const old = bareAmount(row.wholesale_price);
    if (old != null) {
      after.wholesale_price = formatAmountLike(adjustAmount(old, adjustment), row.wholesale_price);
    } else {
      warnings.push(`Wholesale price "${row.wholesale_price}" has no amount to change.`);
    }
  }

  if (wanted.has('tiers') && row.product_type === 'catering') {
    const tiers = readTiers(row.prices);
    if (tiers.length > 0) {
      let changed = false;
      const nextTiers = tiers.map((tier) => {
        const old = parseCatalogUnitPriceAmount(tier.price);
        if (old == null) {
          warnings.push(`Size "${tier.size}" price "${tier.price}" has no amount to change.`);
          return tier;
        }
        changed = true;
        return { ...tier, price: formatAmountLike(adjustAmount(old, adjustment), tier.price) };
      });
      if (changed) after.prices = nextTiers;
    }
  }

  if (row.product_type === 'catering') {
    const problems = cateringCheckoutProblems({
      price: after.price ?? row.price,
      unit_price: after.unit_price ?? row.unit_price,
      prices: after.prices ?? row.prices,
    });
    warnings.push(...problems.map((problem) => `Checkout: ${problem}`));
  }

  return { after, warnings };
}

/** Percentage change between two amounts, for display ("+5.0%"). */
export function percentChange(before: number, after: number): string {
  if (before === 0) return after === 0 ? '0%' : 'new';
  const pct = ((after - before) / before) * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(1)}%`;
}
