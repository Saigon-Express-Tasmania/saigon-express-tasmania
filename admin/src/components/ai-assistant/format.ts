import { changedKeys } from '@/lib/ai/compare';
import { percentChange } from '@/lib/ai/scopes/menu/pricing';
import { parsePlainCatalogPriceLabel } from '@/lib/catering-pricing';
import type { ChangeRow, ChangeSet, ChangeStatus } from '@/lib/ai/types';

const FIELD_LABELS: Record<string, string> = {
  name: 'Name',
  description: 'Description',
  price: 'Price',
  unit_price: 'Unit price',
  wholesale_price: 'Wholesale price',
  prices: 'Sizes',
  serves: 'Serves',
  includes: 'Includes',
  tag: 'Tag',
  note: 'Note',
  unit: 'Pack',
  is_available: 'Available',
  is_published: 'Published',
  is_popular: 'Popular',
  spicy_level: 'Spicy level',
  energy: 'Energy (kJ)',
  sort_order: 'Sort order',
  ingredients: 'Ingredients',
  food_content: 'Dietary flags',
  customization_ids: 'Option groups',
  customizations_disabled: 'Options off',
  category_ids: 'Categories',
  primary_category_id: 'Primary category',
  title: 'Title',
  // Blog posts
  excerpt: 'Excerpt',
  category: 'Category',
  tags: 'Tags',
  slug: 'Address',
  featured_image_url: 'Cover photo',
  primary_keyword: 'Keyword',
  published_at: 'Publish date',
  show_wholesale_cta: 'Wholesale box',
  related_post_ids: 'Related posts',
  // SEO keywords
  keyword: 'Keyword',
  keyword_group: 'Group',
  priority: 'Priority',
  target_page: 'Target page',
  notes: 'Notes',
  status: 'Status',
  season_start: 'Season from',
  season_end: 'Season to',
  needs_research: 'Needs research',
  avg_monthly_searches: 'Searches a month',
  competition: 'Competition',
  // Facebook posts
  link: 'Link',
  reject_reason: 'Reason',
  rejected_at: 'Rejected at',
};

export function fieldLabel(key: string): string {
  return FIELD_LABELS[key] ?? key.replace(/_/g, ' ');
}

const PRICE_KEYS = new Set(['price', 'unit_price', 'wholesale_price']);
const LONG_TEXT_KEYS = new Set(['description', 'note', 'excerpt', 'notes']);
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function isLongText(key: string): boolean {
  return LONG_TEXT_KEYS.has(key);
}

export function formatValue(key: string, value: unknown): string {
  if (value == null) return '—';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  if (typeof value === 'number') {
    if (key === 'price') return `${value.toFixed(2)}`;
    if ((key === 'season_start' || key === 'season_end') && value >= 1 && value <= 12) return MONTH_NAMES[value - 1];
    return String(value);
  }
  if (typeof value === 'string') {
    if (value === '') return '(blank)';
    if (key === 'published_at' && !Number.isNaN(Date.parse(value))) {
      return new Date(value).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' });
    }
    return value;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return '(none)';
    if (key === 'prices') {
      return value
        .map((tier) => {
          const row = (tier ?? {}) as Record<string, unknown>;
          return `${row.size ?? ''}: ${row.price ?? ''}`;
        })
        .join('; ');
    }
    if (key === 'category_ids' || key === 'customization_ids' || key === 'related_post_ids') {
      return value.map((id) => `#${id}`).join(', ');
    }
    return value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('; ');
  }
  if (key === 'food_content') {
    const on = Object.entries(value as Record<string, unknown>)
      .filter(([, flag]) => flag)
      .map(([flag]) => flag.replace(/^(contains|is)_/, '').replace(/_/g, ' '));
    return on.length ? on.join(', ') : '(none)';
  }
  if (key === 'ingredients') {
    return Object.entries(value as Record<string, unknown>)
      .filter(([, text]) => typeof text === 'string' && text)
      .map(([field, text]) => `${field}: ${text}`)
      .join(' · ') || '(none)';
  }
  return JSON.stringify(value);
}

/** "+5.0%" for a price change, when both sides are plain amounts. */
export function priceDelta(key: string, before: unknown, after: unknown): string | null {
  if (!PRICE_KEYS.has(key)) return null;
  const from = typeof before === 'number' ? before : parsePlainCatalogPriceLabel(String(before ?? ''));
  const to = typeof after === 'number' ? after : parsePlainCatalogPriceLabel(String(after ?? ''));
  if (from == null || to == null) return null;
  return percentChange(from, to);
}

export type FieldChange = { key: string; before: unknown; after: unknown; delta: string | null };

export function rowChanges(row: ChangeRow): FieldChange[] {
  if (row.kind === 'image') return [];
  return changedKeys(row).map((key) => ({
    key,
    before: row.before?.[key] ?? null,
    after: row.after[key],
    delta: priceDelta(key, row.before?.[key], row.after[key]),
  }));
}

export type SetState = 'proposed' | 'applied' | 'partial' | 'rejected' | 'reverted' | 'failed';

export function setState(set: ChangeSet): SetState {
  const count = (status: ChangeStatus) => set.rows.filter((row) => row.status === status).length;
  if (count('proposed') > 0) return 'proposed';
  const applied = count('applied');
  if (applied === set.rows.length) return 'applied';
  if (applied > 0) return 'partial';
  if (count('reverted') > 0) return 'reverted';
  if (count('failed') > 0) return 'failed';
  return 'rejected';
}

export const STATE_LABELS: Record<SetState, string> = {
  proposed: 'Waiting for review',
  applied: 'Applied',
  partial: 'Partly applied',
  rejected: 'Rejected',
  reverted: 'Undone',
  failed: 'Failed',
};

export function formatTokens(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1000) return `${(count / 1000).toFixed(1)}k`;
  return String(count);
}

export function formatUsd(amount: number): string {
  return amount < 0.01 && amount > 0 ? `$${amount.toFixed(4)}` : `$${amount.toFixed(2)}`;
}
