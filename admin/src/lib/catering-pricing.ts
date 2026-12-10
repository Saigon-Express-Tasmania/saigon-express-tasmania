/**
 * Catering price rules shared by the Catering Packs page and the AI assistant.
 *
 * The checkout check at the bottom is a port of
 * supabase/functions/_shared/catering-catalog-price.ts (resolveCateringCatalogUnitPrice and its
 * parsers). Keep the two in step: tests/ai-menu-pricing.test.ts compares them.
 */

export function formatCateringPriceLabel(unitPrice: number): string {
  if (Number.isInteger(unitPrice)) {
    return `$${unitPrice}`;
  }
  return new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
  }).format(unitPrice);
}

export function resolveCateringPriceLabel(
  priceLabel: string,
  unitPriceRaw: string,
): string {
  const trimmedPriceLabel = priceLabel.trim();
  if (trimmedPriceLabel) return trimmedPriceLabel;

  const trimmedUnitPrice = unitPriceRaw.trim();
  if (!trimmedUnitPrice) return '';

  const value = Number(trimmedUnitPrice);
  if (!Number.isFinite(value)) return '';

  return formatCateringPriceLabel(value);
}

export function cateringNeedsQuote(unitPriceRaw: string | null | undefined): boolean {
  const trimmed = unitPriceRaw?.trim() ?? '';
  if (!trimmed) return true;
  const value = Number(trimmed);
  return !Number.isFinite(value);
}

// ---------------------------------------------------------------------------
// Port of the checkout's catalogue price check
// ---------------------------------------------------------------------------

export type CateringTierRow = { size: string; price: string };

export function parseCateringTierPrices(value: unknown): CateringTierRow[] {
  if (!Array.isArray(value)) return [];

  return value
    .map((item) => {
      const row = (item ?? {}) as Record<string, unknown>;
      return {
        size: String(row.size ?? '').trim(),
        price: String(row.price ?? '').trim(),
      };
    })
    .filter((tier) => tier.size && tier.price);
}

/** Parse catering catalogue prices stored as "$95", "95", etc. */
export function parseCatalogUnitPriceAmount(
  value: string | null | undefined,
): number | null {
  if (!value?.trim()) return null;

  const withDollar = value.match(/\$\s*(\d+(?:\.\d{1,2})?)/);
  if (withDollar) {
    const amount = Number(withDollar[1]);
    return Number.isFinite(amount) && amount > 0 ? amount : null;
  }

  const plain = value.trim().match(/^(\d+(?:\.\d{1,2})?)$/);
  if (plain) {
    const amount = Number(plain[1]);
    return Number.isFinite(amount) && amount > 0 ? amount : null;
  }

  return null;
}

/** A price label only when it is a bare amount ("$115", "115", "$ 115.50"). */
export function parsePlainCatalogPriceLabel(
  value: string | null | undefined,
): number | null {
  const match = value?.trim().match(/^\$?\s*(\d+(?:\.\d{1,2})?)$/);
  if (!match) return null;

  const amount = Number(match[1]);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

export type CateringPriceRow = {
  unit_price: string | null;
  price?: string | null;
  prices: unknown;
};

/** The amount checkout charges for a pack (or one of its sizes), or null when it needs a quote. */
export function resolveCateringCatalogUnitPrice(
  row: CateringPriceRow,
  options?: { variantLabel?: string | null },
): number | null {
  const tiers = parseCateringTierPrices(row.prices);
  const variant = options?.variantLabel?.trim();

  if (variant) {
    const tier = tiers.find((entry) => entry.size === variant);
    if (tier) {
      const tierAmount = parseCatalogUnitPriceAmount(tier.price);
      if (tierAmount != null) return tierAmount;
    }
  }

  return (
    parseCatalogUnitPriceAmount(row.unit_price) ??
    parsePlainCatalogPriceLabel(row.price)
  );
}

/**
 * Problems checkout would have with a catering row's prices, in plain words. Empty when the pack
 * (and each of its sizes) can be paid online at the price the menu shows.
 */
export function cateringCheckoutProblems(row: CateringPriceRow): string[] {
  const problems: string[] = [];
  const tiers = parseCateringTierPrices(row.prices);

  for (const tier of tiers) {
    if (parseCatalogUnitPriceAmount(tier.price) == null) {
      problems.push(`Size "${tier.size}" has no price checkout can read ("${tier.price}").`);
    }
  }

  const base = resolveCateringCatalogUnitPrice(row);
  if (base == null && tiers.length === 0) {
    problems.push('No price checkout can read: customers will be asked for a quote.');
  }

  const label = parsePlainCatalogPriceLabel(row.price);
  const unit = parseCatalogUnitPriceAmount(row.unit_price);
  if (label != null && unit != null && Math.abs(label - unit) > 0.005) {
    problems.push(`The price label ($${label}) and unit price ($${unit}) disagree.`);
  }

  return problems;
}
