/**
 * Comparing stored values, for the AI assistant's "changed since the proposal" checks.
 * Pure module (no app imports), so tests can load it directly.
 */

/** JSON with sorted object keys, so equal values compare equal whatever their key order. */
export function stableStringify(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(',')}}`;
}

/** One column's value; numbers from numeric columns may come back as numbers or strings. */
function sameValue(a: unknown, b: unknown): boolean {
  if (a == null || b == null) return a == null && b == null;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) === Number(b);
  return stableStringify(a) === stableStringify(b);
}

export function sameValues(
  current: Record<string, unknown>,
  expected: Record<string, unknown>,
  keys: string[] = Object.keys(expected),
): boolean {
  return keys.every((key) => sameValue(current[key], expected[key]));
}

/** Fields of `after` whose value differs from `before`, for display. */
export function changedKeys(row: {
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
}): string[] {
  return Object.keys(row.after).filter(
    (key) => !row.before || !sameValue(row.before[key] ?? null, row.after[key] ?? null),
  );
}

/** Category links compare as sets, plus the primary category. */
export function sameLinks(
  a: { category_ids?: unknown; primary_category_id?: unknown },
  b: { category_ids?: unknown; primary_category_id?: unknown },
): boolean {
  const ids = (value: unknown) =>
    stableStringify([...((value as number[] | undefined) ?? [])].map(Number).sort((x, y) => x - y));
  return ids(a.category_ids) === ids(b.category_ids) &&
    Number(a.primary_category_id ?? 0) === Number(b.primary_category_id ?? 0);
}
