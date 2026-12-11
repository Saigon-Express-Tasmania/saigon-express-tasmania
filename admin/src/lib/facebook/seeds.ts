/**
 * Updating the seed pictures from the Facebook posts page: photos of the Page's old posts,
 * posters uploaded by hand, descriptions (paid) and the playbook (paid). A port of fbposter's
 * seeds.py. A picture is matched by its hash, its Facebook photo id or its look, so nothing is
 * added or described twice, and pictures we made ourselves are never used as seeds.
 */
import { runTask, taskJson } from '@/lib/ai/api';
import { fetchAllRows } from '@/lib/ai/scopes/menu/data';
import { configModel, hobartDay, loadArchive, loadFbConfig, saveFbConfig } from '@/lib/ai/scopes/facebook/data';
import { base64ToBlob, lookOfBitmap, openPicture, sha256Hex, shrinkToJpeg } from '@/lib/ai/scopes/facebook/images';
import { isLook, type Look, sameLook } from '@/lib/ai/scopes/facebook/look';
import {
  type ArchivePost,
  DESCRIBE_INSTRUCTIONS,
  type Description,
  DESCRIPTION_SCHEMA,
  describeHint,
  PLAYBOOK_SCHEMA,
  PLAYBOOK_SYSTEM,
  PLAYBOOK_TASK,
  PLAYBOOK_TOKENS,
  playbookMarkdown,
  playbookPosts,
  postText,
} from '@/lib/ai/scopes/facebook/prompts';
import { CHAT_MODELS } from '@/lib/ai/models';
import { deleteR2Object, getR2PublicUrl, uploadR2Object } from '@/lib/r2-client';
import supabase from '@/lib/supabase/client';
import { downloadPagePhoto } from './page-api';

export const SEED_FOLDER = 'facebook/seeds';
const SEED_PIXELS = 1280;
const SEED_QUALITY = 0.85;
const DESCRIBE_TOKENS = 3_000;
/** Rough tokens of one description: a 1280-pixel picture in, a short JSON answer out. */
const DESCRIBE_INPUT_TOKENS = 2_200;
const DESCRIBE_OUTPUT_TOKENS = 300;

type Known = { id: string; sha256: string; photo_ids: string[]; look: Look | null };
type Ours = { sha256: string; look: Look | null };

export type SeedIndex = { known: Known[]; ours: Ours[] };

/** What is already a seed, and the images of our own posts (which are never seeds). */
export async function loadSeedIndex(): Promise<SeedIndex> {
  const [known, posts] = await Promise.all([
    fetchAllRows<Known>((from, to) => supabase.from('fb_seed_pictures').select('id, sha256, photo_ids, look').order('id').range(from, to)),
    fetchAllRows<{ images: Array<{ sha256?: string; look?: unknown }> }>((from, to) =>
      supabase.from('fb_posts').select('images').order('id').range(from, to),
    ),
  ]);
  const ours = posts.flatMap((post) =>
    (post.images ?? []).map((image) => ({ sha256: image.sha256 ?? '', look: isLook(image.look) ? image.look : null })),
  );
  return { known: known.map((row) => ({ ...row, look: isLook(row.look) ? row.look : null })), ours };
}

export type AddOutcome = { status: 'added' | 'known' | 'ours'; id: string | null };

/** Adds one picture as a seed (not yet described), unless it is one already, or one of ours. */
export async function addPicture(
  blob: Blob,
  options: { name: string; source: 'archive' | 'upload'; photoId?: string; index: SeedIndex },
): Promise<AddOutcome> {
  const sha256 = await sha256Hex(await blob.arrayBuffer());
  const picture = await openPicture(blob);
  try {
    const look = await lookOfBitmap(picture);
    if (options.index.ours.some((image) => image.sha256 === sha256 || (image.look && sameLook(image.look, look)))) {
      return { status: 'ours', id: null };
    }
    const match =
      options.index.known.find((seed) => seed.sha256 === sha256) ??
      (options.photoId ? options.index.known.find((seed) => seed.photo_ids.includes(options.photoId!)) : undefined) ??
      options.index.known.find((seed) => seed.look && sameLook(seed.look, look));
    if (match) {
      if (options.photoId && !match.photo_ids.includes(options.photoId)) {
        const photoIds = [...match.photo_ids, options.photoId].sort();
        const { error } = await supabase.from('fb_seed_pictures').update({ photo_ids: photoIds }).eq('id', match.id);
        if (error) throw new Error(`Could not save the photo id: ${error.message}`);
        match.photo_ids = photoIds;
      }
      return { status: 'known', id: match.id };
    }
    const id = sha256.slice(0, 10);
    const small = await shrinkToJpeg(picture, SEED_PIXELS, SEED_QUALITY);
    const path = `${SEED_FOLDER}/${id}.jpg`;
    await uploadR2Object(path, small.bytes, 'image/jpeg');
    const row = {
      id,
      name: options.name.slice(0, 200),
      sha256,
      photo_ids: options.photoId ? [options.photoId] : [],
      look,
      source: options.source,
      image_url: getR2PublicUrl(path),
      image_path: path,
      width: small.width,
      height: small.height,
    };
    const { error } = await supabase.from('fb_seed_pictures').insert(row);
    if (error) throw new Error(`Could not save the picture: ${error.message}`);
    options.index.known.push({ id, sha256, photo_ids: row.photo_ids, look });
    return { status: 'added', id };
  } finally {
    picture.close();
  }
}

/** Downloads one photo of the Page (through the facebook-page function) and adds it. */
export async function addPagePhoto(photoId: string, index: SeedIndex): Promise<AddOutcome> {
  if (index.known.some((seed) => seed.photo_ids.includes(photoId))) {
    return { status: 'known', id: index.known.find((seed) => seed.photo_ids.includes(photoId))!.id };
  }
  const photo = await downloadPagePhoto(photoId);
  return addPicture(base64ToBlob(photo.data, photo.contentType), { name: `${photoId}.jpg`, source: 'archive', photoId, index });
}

// ---------------------------------------------------------------------------
// Describing (paid)
// ---------------------------------------------------------------------------

export type Undescribed = { id: string; image_url: string; image_path: string | null; photo_ids: string[]; hint: string };

/** Pictures with an image and no description, each with the text of the post it came from. */
export async function undescribedPictures(): Promise<Undescribed[]> {
  const { data, error } = await supabase
    .from('fb_seed_pictures')
    .select('id, image_url, image_path, photo_ids')
    .is('description', null)
    .is('skipped', null)
    .not('image_url', 'is', null)
    .order('created_at');
  if (error) throw new Error(`Could not read the seed pictures: ${error.message}`);
  if (!data?.length) return [];
  const archive = await loadArchive();
  const textOf = new Map<string, string>();
  for (const post of archive) for (const photo of post.photos) if (!textOf.has(photo)) textOf.set(photo, post.message);
  return data.map((row) => ({
    id: row.id as string,
    image_url: row.image_url as string,
    image_path: (row.image_path as string | null) ?? null,
    photo_ids: (row.photo_ids as string[]) ?? [],
    hint: ((row.photo_ids as string[]) ?? []).map((photo) => textOf.get(photo)).find(Boolean) ?? '',
  }));
}

export function describeCostEstimate(model: string, count: number): number {
  const price = CHAT_MODELS.find((option) => option.id === model) ?? CHAT_MODELS[0];
  return (count * (DESCRIBE_INPUT_TOKENS * price.inputPrice + DESCRIBE_OUTPUT_TOKENS * price.outputPrice)) / 1_000_000;
}

/** Describes one picture and saves it. What would go wrong again is saved as skipped, as fbposter does. */
export async function describePicture(picture: Undescribed, model: string, signal?: AbortSignal): Promise<number> {
  const hint = describeHint(picture.hint);
  let cost = 0;
  let skipped: string | null = null;
  let description: Description | null = null;
  for (const attempt of [1, 2]) {
    const { message, costUsd } = await runTask(
      {
        purpose: 'describe-picture',
        model,
        effort: 'low',
        maxTokens: DESCRIBE_TOKENS,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'url', url: picture.image_url } },
              { type: 'text', text: DESCRIBE_INSTRUCTIONS },
              ...(hint ? [{ type: 'text' as const, text: hint }] : []),
            ],
          },
        ],
        outputSchema: DESCRIPTION_SCHEMA as unknown as Record<string, unknown>,
      },
      signal,
    );
    cost += costUsd;
    if (message.stop_reason === 'refusal') {
      skipped = 'Claude declined to describe it';
      break;
    }
    try {
      description = taskJson<Description>(message);
      break;
    } catch {
      if (attempt === 2) skipped = 'no usable answer';
    }
  }
  // Like fbposter: a picture with people is never kept on the public CDN, nor offered to Gemini.
  const withPeople = Boolean(description?.has_people);
  if (withPeople && picture.image_path?.startsWith(`${SEED_FOLDER}/`)) {
    await deleteR2Object(picture.image_path).catch((err) => console.warn('Could not remove a picture with people', err));
  }
  const { error } = await supabase
    .from('fb_seed_pictures')
    .update({
      description,
      skipped,
      model,
      described_at: new Date().toISOString(),
      ...(withPeople ? { image_url: null, image_path: null } : {}),
    })
    .eq('id', picture.id);
  if (error) throw new Error(`Could not save the description of ${picture.id}: ${error.message}`);
  return cost;
}

// ---------------------------------------------------------------------------
// The playbook (paid)
// ---------------------------------------------------------------------------

export async function playbookModel(): Promise<string> {
  return configModel(await loadFbConfig(), 'check_model');
}

/** Rewrites the playbook from the saved old posts, like `fbposter seeds update --playbook`. */
export async function rewritePlaybook(signal?: AbortSignal): Promise<{ cost: number; posts: number }> {
  const archive: ArchivePost[] = await loadArchive();
  const chosen = playbookPosts(archive);
  if (!chosen.length) throw new Error('There are no saved posts with text yet. Sync the Page posts first.');
  const posts = new Map(chosen.map((post) => [post.id, post]));
  const listing = chosen.map(postText).join('\n\n');
  const { message, costUsd } = await runTask(
    {
      purpose: 'playbook',
      model: await playbookModel(),
      effort: 'medium',
      maxTokens: PLAYBOOK_TOKENS,
      system: PLAYBOOK_SYSTEM,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: `<old_posts>\n${listing}\n</old_posts>` },
            { type: 'text', text: PLAYBOOK_TASK },
          ],
        },
      ],
      outputSchema: PLAYBOOK_SCHEMA as unknown as Record<string, unknown>,
    },
    signal,
  );
  if (message.stop_reason === 'refusal') throw new Error('Claude declined to write the playbook.');
  const answer = taskJson<{ guide: string; best_posts: string[] }>(message);
  const best = [...new Set(answer.best_posts)].map((id) => posts.get(id)).filter((post) => post !== undefined);
  await saveFbConfig({ playbook: playbookMarkdown({ guide: answer.guide, best, postCount: chosen.length, today: hobartDay() }) });
  return { cost: costUsd, posts: chosen.length };
}
