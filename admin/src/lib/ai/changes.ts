/**
 * Proposals from the AI assistant: logging them to public.ai_changes, writing them to the
 * catalogue (with the admin's own session, so RLS applies), rejecting them and undoing them.
 *
 * A row is only written when the record still holds the values it had when the change was
 * proposed; otherwise it is marked failed ("changed since the proposal"), so the assistant never
 * overwrites an edit someone made in the meantime. Undo works the same way in reverse.
 */
import { syncProductCategories } from '@/lib/product-categories';
import supabase from '@/lib/supabase/client';
import { revalidateWebsite } from '@/lib/revalidate-website';
import { applyPostRow, revertPostRow } from './blog-apply';
import { sameLinks, sameValues } from './compare';
import { buildProductImagePatch } from './product-images';
import type { ChangeRow, ChangeSet, ChangeStatus, ToolContext } from './types';

// ---------------------------------------------------------------------------
// Reading the current state of a record
// ---------------------------------------------------------------------------

async function readRecord(row: ChangeRow, keys: string[]): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase
    .from(row.table)
    .select(keys.join(', '))
    .eq('id', row.recordId)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as Record<string, unknown> | null) ?? null;
}

export async function readProductCategoryLinks(
  productId: number,
): Promise<{ category_ids: number[]; primary_category_id: number | null }> {
  const { data, error } = await supabase
    .from('product_categories')
    .select('category_id, is_primary')
    .eq('product_id', productId);
  if (error) throw error;
  const rows = (data ?? []) as Array<{ category_id: number; is_primary: boolean }>;
  return {
    category_ids: rows.map((r) => Number(r.category_id)).sort((a, b) => a - b),
    primary_category_id: rows.find((r) => r.is_primary)?.category_id ?? null,
  };
}

async function productSortOrder(productId: number): Promise<number> {
  const { data } = await supabase.from('products').select('sort_order').eq('id', productId).maybeSingle();
  return Number((data as { sort_order?: number } | null)?.sort_order ?? 0) || 0;
}

// ---------------------------------------------------------------------------
// Logging (public.ai_changes)
// ---------------------------------------------------------------------------

/** Keys stored next to an image row's `after` in the log; they are not product columns. */
const IMAGE_LOG_KEYS = ['draft_url', 'draft_path', 'prompt', 'model', 'product_type', 'slug'] as const;

function loggedAfter(row: ChangeRow): Record<string, unknown> {
  if (!row.image) return row.after;
  return {
    ...row.after,
    draft_url: row.image.draftUrl,
    draft_path: row.image.draftPath ?? null,
    prompt: row.image.prompt,
    model: row.image.model,
    product_type: row.image.productType,
    slug: row.image.slug,
  };
}

/** The tag of every product type, for rows read back from the log (their type is not stored). */
const ALL_PRODUCT_TAGS = ['menu', 'catering-packs', 'wholesale-products'];

export type ChangeLogRow = {
  id: number;
  conversation_id: string | null;
  interaction_id: number | null;
  proposal_id: string;
  tool: string;
  summary: string | null;
  table_name: ChangeRow['table'];
  record_id: string;
  label: string | null;
  before: Record<string, unknown> | null;
  after: Record<string, unknown>;
  status: ChangeStatus;
  error: string | null;
  created_at: string;
};

/** Rebuilds a proposal row from public.ai_changes, so it can be undone from the log. */
export function changeRowFromLog(log: ChangeLogRow): ChangeRow {
  const after = { ...(log.after ?? {}) };
  const isImage = log.table_name === 'products' && typeof after.draft_url === 'string';
  let image: ChangeRow['image'];
  if (isImage) {
    const type = String(after.product_type ?? '');
    image = {
      draftUrl: String(after.draft_url),
      draftPath: after.draft_path ? String(after.draft_path) : undefined,
      prompt: String(after.prompt ?? ''),
      model: String(after.model ?? ''),
      productType: type === 'catering' || type === 'wholesale' ? type : 'alacarte',
      slug: String(after.slug ?? `product-${log.record_id}`),
    };
    for (const key of IMAGE_LOG_KEYS) delete after[key];
  }
  // Blog post rows carry their photos (_photos), even an empty list; a status change does not.
  const isPost = log.table_name === 'blog_posts' && '_photos' in after;
  const kind: ChangeRow['kind'] = isImage
    ? 'image'
    : isPost
      ? 'post'
      : log.table_name === 'product_categories'
        ? 'categories'
        : log.before == null
          ? 'insert'
          : 'update';
  const tags =
    log.table_name === 'blog_posts'
      ? ['blog-posts']
      : log.table_name === 'seo_keywords' || log.table_name === 'fb_posts'
        ? []
        : log.table_name === 'product_customization_options' || log.table_name === 'product_customizations'
          ? ['product-customizations']
          : log.table_name === 'categories' || log.table_name === 'product_categories'
            ? ['categories', ...ALL_PRODUCT_TAGS]
            : ALL_PRODUCT_TAGS;
  return {
    key: String(log.id),
    table: log.table_name,
    kind,
    recordId: log.record_id === '(new)' ? '' : log.record_id,
    label: log.label ?? `${log.table_name} #${log.record_id}`,
    before: log.before,
    after,
    warnings: [],
    status: log.status,
    error: log.error ?? undefined,
    logId: log.id,
    revalidateTags: tags,
    image,
  };
}

export async function logProposal(set: ChangeSet, conversationId: string): Promise<void> {
  const { data: auth } = await supabase.auth.getUser();
  const payload = set.rows.map((row) => ({
    conversation_id: conversationId,
    interaction_id: set.interactionId,
    proposal_id: set.proposalId,
    user_id: auth.user?.id ?? null,
    tool: set.tool,
    summary: set.summary,
    table_name: row.table,
    record_id: row.recordId || '(new)',
    label: row.label,
    before: row.before,
    after: loggedAfter(row),
    status: row.status,
  }));
  const { data, error } = await supabase.from('ai_changes').insert(payload).select('id');
  if (error) throw new Error(`Could not log the proposal: ${error.message}`);
  (data ?? []).forEach((logged, index) => {
    set.rows[index].logId = Number((logged as { id: number }).id);
  });
}

async function logStatus(row: ChangeRow, status: ChangeStatus, extra: Record<string, unknown> = {}) {
  if (!row.logId) return;
  const { error } = await supabase
    .from('ai_changes')
    .update({ status, error: row.error ?? null, ...extra })
    .eq('id', row.logId);
  if (error) console.error('[ai] Could not update the change log:', error.message);
}

// ---------------------------------------------------------------------------
// Website cache
// ---------------------------------------------------------------------------

export { revalidateWebsite };

// ---------------------------------------------------------------------------
// Apply
// ---------------------------------------------------------------------------

const PRODUCT_TIMESTAMP = () => ({ updated_at: new Date().toISOString() });

async function applyRow(row: ChangeRow, uploadMedia: ToolContext['uploadMedia']): Promise<void> {
  switch (row.kind) {
    case 'update': {
      const keys = Object.keys(row.after);
      const current = await readRecord(row, keys);
      if (!current) throw new Error('The record no longer exists.');
      if (row.before && !sameValues(current, row.before)) {
        throw new Error('Changed since the proposal. Ask the assistant to look again.');
      }
      const patch = { ...row.after, ...(row.table === 'products' ? PRODUCT_TIMESTAMP() : {}) };
      const { error } = await supabase.from(row.table).update(patch).eq('id', row.recordId);
      if (error) throw error;
      return;
    }

    case 'insert': {
      if (row.table === 'products') {
        const { data: taken } = await supabase.from('products').select('id').eq('id', row.recordId).maybeSingle();
        if (taken) throw new Error(`Product id ${row.recordId} is already used. Ask the assistant to propose it again.`);
      }
      const { data, error } = await supabase.from(row.table).insert(row.after).select('id').single();
      if (error) throw error;
      const id = String((data as { id: number | string }).id);
      if (!row.recordId) {
        row.recordId = id;
        if (row.logId) await supabase.from('ai_changes').update({ record_id: id }).eq('id', row.logId);
      }
      return;
    }

    case 'categories': {
      const productId = Number(row.recordId);
      if (row.before) {
        const current = await readProductCategoryLinks(productId);
        if (!sameLinks(current, row.before)) {
          throw new Error('Category links changed since the proposal. Ask the assistant to look again.');
        }
      }
      await syncProductCategories(
        productId,
        (row.after.category_ids as number[]) ?? [],
        (row.after.primary_category_id as number | null) ?? null,
        await productSortOrder(productId),
      );
      return;
    }

    case 'post':
      await applyPostRow(row, uploadMedia);
      return;

    case 'image': {
      if (!row.image) throw new Error('This change has no image.');
      const keys = Object.keys(row.before ?? { image_urls: null });
      const current = await readRecord(row, ['image_urls', ...keys.filter((k) => k !== 'image_urls')]);
      if (!current) throw new Error('The product no longer exists.');
      if (row.before && !sameValues(current, row.before)) {
        throw new Error('The product image changed since the proposal.');
      }
      const patch = await buildProductImagePatch(row.image, current.image_urls, uploadMedia);
      const { error } = await supabase
        .from('products')
        .update({ ...patch, ...PRODUCT_TIMESTAMP() })
        .eq('id', row.recordId);
      if (error) throw error;
      // The real URLs are only known now; undo compares against them.
      row.after = patch;
      if (row.logId) {
        await supabase.from('ai_changes').update({ after: loggedAfter(row) }).eq('id', row.logId);
      }
      return;
    }
  }
}

function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (err && typeof err === 'object' && 'message' in err) return String((err as { message: unknown }).message);
  return 'Unknown error';
}

export type ApplyOutcome = {
  applied: number;
  failed: number;
  failures: Array<{ label: string; error: string }>;
  revalidateError?: string;
};

/**
 * Writes the chosen rows in order. Rows of a new product (insert, then its categories) run in
 * order, so the category links are only written once the product exists.
 */
export async function applyChangeRows(
  rows: ChangeRow[],
  uploadMedia: ToolContext['uploadMedia'],
  onRowUpdate?: (row: ChangeRow) => void,
): Promise<ApplyOutcome> {
  const outcome: ApplyOutcome = { applied: 0, failed: 0, failures: [] };
  const tags: string[] = [];
  const failedInserts = new Set<string>();

  for (const row of rows) {
    if (row.status !== 'proposed') continue;
    try {
      if (row.kind === 'categories' && failedInserts.has(row.recordId)) {
        throw new Error('The product was not created.');
      }
      await applyRow(row, uploadMedia);
      row.status = 'applied';
      row.error = undefined;
      outcome.applied++;
      tags.push(...row.revalidateTags);
      await logStatus(row, 'applied', { applied_at: new Date().toISOString() });
    } catch (err) {
      row.status = 'failed';
      row.error = errorText(err);
      if (row.kind === 'insert') failedInserts.add(row.recordId);
      outcome.failed++;
      outcome.failures.push({ label: row.label, error: row.error });
      await logStatus(row, 'failed');
    }
    onRowUpdate?.(row);
  }

  try {
    await revalidateWebsite(tags);
  } catch (err) {
    outcome.revalidateError = errorText(err);
  }
  return outcome;
}

export async function rejectChangeRows(rows: ChangeRow[], onRowUpdate?: (row: ChangeRow) => void) {
  for (const row of rows) {
    if (row.status !== 'proposed') continue;
    row.status = 'rejected';
    await logStatus(row, 'rejected');
    onRowUpdate?.(row);
  }
}

// ---------------------------------------------------------------------------
// Undo
// ---------------------------------------------------------------------------

async function revertRow(row: ChangeRow): Promise<void> {
  switch (row.kind) {
    case 'post':
      await revertPostRow(row);
      return;

    case 'update':
    case 'image': {
      if (!row.before) throw new Error('Nothing to restore.');
      const keys = Object.keys(row.after);
      const current = await readRecord(row, keys);
      if (!current) throw new Error('The record no longer exists.');
      if (!sameValues(current, row.after, keys)) {
        throw new Error('Changed again since the assistant wrote it; not undone.');
      }
      const patch = { ...row.before, ...(row.table === 'products' ? PRODUCT_TIMESTAMP() : {}) };
      const { error } = await supabase.from(row.table).update(patch).eq('id', row.recordId);
      if (error) throw error;
      return;
    }

    case 'insert': {
      if (!row.recordId) throw new Error('The new record has no id.');
      const { error } = await supabase.from(row.table).delete().eq('id', row.recordId);
      if (error) throw error;
      return;
    }

    case 'categories': {
      // No `before`: the links of a product the assistant created, which had none.
      const before = row.before ?? { category_ids: [], primary_category_id: null };
      const productId = Number(row.recordId);
      const current = await readProductCategoryLinks(productId);
      if (!sameLinks(current, row.after)) {
        throw new Error('Category links changed again since the assistant wrote them; not undone.');
      }
      await syncProductCategories(
        productId,
        (before.category_ids as number[]) ?? [],
        (before.primary_category_id as number | null) ?? null,
        await productSortOrder(productId),
      );
      return;
    }
  }
}

/** Undoes applied rows, newest first. */
export async function revertChangeRows(
  rows: ChangeRow[],
  onRowUpdate?: (row: ChangeRow) => void,
): Promise<ApplyOutcome> {
  const outcome: ApplyOutcome = { applied: 0, failed: 0, failures: [] };
  const tags: string[] = [];
  for (const row of [...rows].reverse()) {
    if (row.status !== 'applied') continue;
    try {
      await revertRow(row);
      row.status = 'reverted';
      row.error = undefined;
      outcome.applied++;
      tags.push(...row.revalidateTags);
      await logStatus(row, 'reverted', { reverted_at: new Date().toISOString() });
    } catch (err) {
      row.error = errorText(err);
      outcome.failed++;
      outcome.failures.push({ label: row.label, error: row.error });
      await logStatus(row, 'applied');
    }
    onRowUpdate?.(row);
  }
  try {
    await revalidateWebsite(tags);
  } catch (err) {
    outcome.revalidateError = errorText(err);
  }
  return outcome;
}
