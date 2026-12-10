/**
 * Option keys, the same rule as the Customizations page (keyFromTitle in Customizations.tsx):
 * lowercase ASCII words joined by "_", starting with a letter. Pure module, for tests.
 */
export function optionKeyFromTitle(text: string): string {
  const normalized = text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'd')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');
  if (!normalized) return '';
  return normalized.replace(/^[^a-z]+/, '');
}

/** A key not in `taken`: the title's key, then key_2, key_3, … */
export function uniqueOptionKey(title: string, taken: Set<string>): string {
  const base = optionKeyFromTitle(title) || 'option';
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  return key;
}
