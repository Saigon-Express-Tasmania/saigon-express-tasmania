/**
 * Writing and undoing the AI assistant's blog post proposals (change rows of kind "post").
 *
 * A post row's `after` holds the blog_posts columns plus two extras:
 *   related_post_ids  the post's related posts (blog_post_related), in order
 *   _photos           photos chosen for it, written into the content and the cover as placeholder
 *                     URLs (photoPlaceholder) until the proposal is applied
 * `before` is null for a new post; for an edit it holds the old values of the changed columns (and
 * related_post_ids when those change).
 *
 * Photos are stored only when the proposal is applied, so a rejected draft leaves nothing behind:
 * our catalogue photos keep their CDN URL, Unsplash photos are hotlinked (their terms ask for it,
 * and admin-seo reports the use), and the other libraries' photos are downloaded through admin-seo
 * (looked up again by key), made into WebP at most 1600 px wide and uploaded to R2.
 */
import { toWebp } from '@/lib/image-resize';
import supabase from '@/lib/supabase/client';
import { appendUploadedAsset, normalizeBlogPostReference, type BlogPostUploadedAsset } from '@/types/BlogPost';
import { sameValues, stableStringify } from './compare';
import { fetchStockPhoto } from './seo-api';
import type { ChangeRow, ToolContext } from './types';

export const PHOTO_PLACEHOLDER_PREFIX = 'https://ai-draft.invalid/photo/';

/** Where a chosen photo goes in a draft until the proposal is applied. */
export function photoPlaceholder(key: string): string {
  return `${PHOTO_PLACEHOLDER_PREFIX}${encodeURIComponent(key)}`;
}

export type PostPhoto = {
  key: string;
  role: 'cover' | 'inline';
  slot?: number;
  alt: string;
  /** A small copy, for the preview. */
  previewUrl: string;
  /** Catalogue photos: their CDN URL, stored as it is. */
  url?: string;
  width: number;
  height: number;
  /** The library, photographer and licence, for the card. */
  credit: string;
};

export type PostAfter = Record<string, unknown> & { related_post_ids?: number[]; _photos?: PostPhoto[] };

const EXTRA_KEYS = ['related_post_ids', '_photos'];

/** The blog_posts columns of a post row's values (without the extras). */
export function postColumns(values: Record<string, unknown> | null | undefined): Record<string, unknown> {
  const out = { ...(values ?? {}) };
  for (const key of EXTRA_KEYS) delete out[key];
  return out;
}

/** The draft with each photo's preview in place of its placeholder, for showing it before it is applied. */
export function withPreviewPhotos(values: Record<string, unknown>): Record<string, unknown> {
  const photos = ((values as PostAfter)._photos ?? []) as PostPhoto[];
  if (!photos.length) return values;
  const urls = new Map(photos.map((p) => [photoPlaceholder(p.key), p.previewUrl]));
  return swapUrls(values, urls);
}

function swapUrls(values: Record<string, unknown>, urls: Map<string, string>): Record<string, unknown> {
  const out = { ...values };
  for (const field of ['content', 'featured_image_url']) {
    let value = out[field];
    if (typeof value !== 'string') continue;
    for (const [from, to] of urls) value = (value as string).split(from).join(to);
    out[field] = value;
  }
  return out;
}

async function readRelated(postId: number): Promise<number[]> {
  const { data, error } = await supabase
    .from('blog_post_related')
    .select('related_post_id, sort_order')
    .eq('post_id', postId)
    .order('sort_order', { ascending: true });
  if (error) throw error;
  return ((data ?? []) as Array<{ related_post_id: number }>).map((row) => Number(row.related_post_id));
}

async function saveRelated(postId: number, ids: number[]): Promise<void> {
  const { error: deleteError } = await supabase.from('blog_post_related').delete().eq('post_id', postId);
  if (deleteError) throw deleteError;
  const unique = [...new Set(ids.map(Number))].filter((id) => id && id !== postId).slice(0, 3);
  if (!unique.length) return;
  const { error } = await supabase
    .from('blog_post_related')
    .insert(unique.map((id, index) => ({ post_id: postId, related_post_id: id, sort_order: index + 1 })));
  if (error) throw error;
}

const sameIds = (a: unknown, b: unknown) => stableStringify((a as number[]) ?? []) === stableStringify((b as number[]) ?? []);

async function readPost(id: string, keys: string[]): Promise<Record<string, unknown> | null> {
  const { data, error } = await supabase
    .from('blog_posts')
    .select([...new Set(['id', 'slug', ...keys])].join(', '))
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as Record<string, unknown> | null) ?? null;
}

function base64ToBlob(base64: string, type: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

async function storePhoto(
  photo: PostPhoto,
  slug: string,
  uploadMedia: ToolContext['uploadMedia'],
): Promise<{ url: string; uploaded?: Omit<BlogPostUploadedAsset, 'uploadedAt'> }> {
  if (photo.key.startsWith('catalogue:')) {
    if (!photo.url) throw new Error(`Catalogue photo ${photo.key} has no URL.`);
    return { url: photo.url };
  }
  const fetched = await fetchStockPhoto(photo.key);
  if (fetched.url) return { url: fetched.url };
  if (!fetched.base64) throw new Error(`Photo ${photo.key} could not be downloaded.`);
  const name = photo.key.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 60);
  const { file } = await toWebp(base64ToBlob(fetched.base64, fetched.contentType), name, 1600);
  const fileName = `${name}.webp`;
  const { path, publicUrl } = await uploadMedia(file, {
    folder: `blog-posts/generated/${slug || 'draft'}`,
    fileName,
    upsert: true,
  });
  return { url: publicUrl, uploaded: { path, publicUrl, fileName } };
}

/** Writes a post row: stores its photos, then creates or updates the post and its related posts. */
export async function applyPostRow(row: ChangeRow, uploadMedia: ToolContext['uploadMedia']): Promise<void> {
  const after = row.after as PostAfter;
  const columns = postColumns(after);
  const photos = after._photos ?? [];
  const isInsert = !row.before;
  let slug = String(columns.slug ?? '');
  let currentReference: unknown = null;

  if (!isInsert) {
    const before = row.before ?? {};
    const keys = Object.keys(postColumns(before));
    const current = await readPost(row.recordId, [...keys, 'reference']);
    if (!current) throw new Error('The post no longer exists.');
    if (!sameValues(current, postColumns(before), keys)) {
      throw new Error('The post changed since the proposal. Ask the assistant to look again.');
    }
    if ('related_post_ids' in before && !sameIds(await readRelated(Number(row.recordId)), before.related_post_ids)) {
      throw new Error('The related posts changed since the proposal. Ask the assistant to look again.');
    }
    currentReference = current.reference;
    slug ||= String(current.slug ?? '');
  } else {
    const { data: taken } = await supabase.from('blog_posts').select('id').eq('slug', slug).maybeSingle();
    if (taken) throw new Error(`The slug "${slug}" is already used. Ask the assistant to propose the post again.`);
  }

  // Photos still in the draft (the admin may have been shown fewer than were chosen).
  const draftText = `${String(columns.content ?? '')} ${String(columns.featured_image_url ?? '')}`;
  const urls = new Map<string, string>();
  const uploaded: Array<Omit<BlogPostUploadedAsset, 'uploadedAt'>> = [];
  for (const photo of photos) {
    const placeholder = photoPlaceholder(photo.key);
    if (!draftText.includes(placeholder) || urls.has(placeholder)) continue;
    const stored = await storePhoto(photo, slug, uploadMedia);
    urls.set(placeholder, stored.url);
    if (stored.uploaded) uploaded.push(stored.uploaded);
  }
  const values = swapUrls(columns, urls);
  if (String(values.content ?? '').includes(PHOTO_PLACEHOLDER_PREFIX)) {
    throw new Error('A photo of the draft could not be stored.');
  }

  if (isInsert || uploaded.length) {
    let reference = normalizeBlogPostReference(isInsert ? values.reference : currentReference);
    for (const asset of uploaded) reference = appendUploadedAsset(reference, asset);
    values.reference = reference;
  }

  let postId = row.recordId;
  if (isInsert) {
    const { data, error } = await supabase.from('blog_posts').insert(values).select('id').single();
    if (error) throw error;
    postId = String((data as { id: number }).id);
    row.recordId = postId;
    if (row.logId) await supabase.from('ai_changes').update({ record_id: postId }).eq('id', row.logId);
  } else {
    const { error } = await supabase.from('blog_posts').update(values).eq('id', postId);
    if (error) throw error;
  }

  if (after.related_post_ids) await saveRelated(Number(postId), after.related_post_ids);

  // The stored URLs are only known now; undo compares against them.
  row.after = {
    ...values,
    ...(after.related_post_ids ? { related_post_ids: after.related_post_ids } : {}),
    _photos: photos,
  };
  if (row.logId) await supabase.from('ai_changes').update({ after: row.after }).eq('id', row.logId);
}

/** Undoes a post row: deletes a new post, or puts an edited one back, if nobody changed it since. */
export async function revertPostRow(row: ChangeRow): Promise<void> {
  if (!row.recordId) throw new Error('The new post has no id.');
  const after = row.after as PostAfter;
  // The reference (uploaded files, generator notes) is never put back: it only grows.
  const keys = Object.keys(postColumns(after)).filter((key) => key !== 'reference');
  const current = await readPost(row.recordId, keys);
  if (!current) {
    if (!row.before) return; // Already deleted.
    throw new Error('The post no longer exists.');
  }
  if (!sameValues(current, postColumns(after), keys)) {
    throw new Error('The post was edited again since the assistant wrote it; not undone.');
  }
  const postId = Number(row.recordId);
  if (after.related_post_ids && !sameIds(await readRelated(postId), after.related_post_ids)) {
    throw new Error('The related posts changed again since the assistant wrote them; not undone.');
  }

  if (!row.before) {
    const { error: relatedError } = await supabase.from('blog_post_related').delete().eq('post_id', postId);
    if (relatedError) throw relatedError;
    const { error } = await supabase.from('blog_posts').delete().eq('id', postId);
    if (error) throw error;
    return;
  }

  const restore = postColumns(row.before);
  delete restore.reference;
  if (Object.keys(restore).length) {
    const { error } = await supabase.from('blog_posts').update(restore).eq('id', postId);
    if (error) throw error;
  }
  if ('related_post_ids' in row.before) await saveRelated(postId, (row.before.related_post_ids as number[]) ?? []);
}
