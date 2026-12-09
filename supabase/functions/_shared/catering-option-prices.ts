import type { OrderItemCustomisationGroupSnapshot } from "./order-item-customisation.ts";

/** Catering option groups by key, as stored in product_customizations (kind catering). */
export type CateringOptionCatalog = Record<
  string,
  {
    title: string;
    sortOrder: number;
    options: Record<string, { title: string; price: number }>;
  }
>;

export type ResolvedCateringOptions = {
  /** Sum of the selected options' prices, added to one unit of the item. */
  extraPrice: number;
  /** Selected groups and options with their catalogue titles. */
  groups: OrderItemCustomisationGroupSnapshot[];
};

function normalizeLabel(label: string): string {
  return label.trim().replace(/:+\s*$/u, "");
}

/**
 * Price a cart line's option selections from the catalogue. Returns null when a
 * selected group or option is not in the catalogue (it was renamed or removed
 * after the item went into the cart).
 */
export function resolveCateringOptionSelections(
  selections: Record<string, string[]>,
  catalog: CateringOptionCatalog,
): ResolvedCateringOptions | null {
  const chosen: { sortOrder: number; snapshot: OrderItemCustomisationGroupSnapshot }[] = [];
  let extraCents = 0;

  for (const [groupKey, optionKeys] of Object.entries(selections)) {
    if (optionKeys.length === 0) continue;

    const group = catalog[groupKey];
    if (!group) return null;

    const options: OrderItemCustomisationGroupSnapshot["options"] = [];
    for (const optionKey of new Set(optionKeys)) {
      const option = group.options[optionKey];
      if (!option) return null;
      extraCents += Math.round(option.price * 100);
      options.push({ key: optionKey, title: normalizeLabel(option.title) });
    }

    chosen.push({
      sortOrder: group.sortOrder,
      snapshot: { key: groupKey, title: normalizeLabel(group.title), options },
    });
  }

  chosen.sort((a, b) => a.sortOrder - b.sortOrder);

  return {
    extraPrice: extraCents / 100,
    groups: chosen.map((entry) => entry.snapshot),
  };
}
