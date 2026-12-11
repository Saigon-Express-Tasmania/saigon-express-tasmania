/**
 * Write tools of the Facebook scope: making images (paid) and proposing drafts. A draft is a
 * proposal like any other: the admin applies it (or Auto-apply does), and it can be undone.
 * Nothing here publishes; the fb_posts_guard trigger would refuse it anyway.
 */
import type { z } from 'zod';
import { generateImage, runTask, taskJson } from '../../api';
import type { AiMessage, ChangeSet, ToolContext, ToolResult } from '../../types';
import { ToolInputError } from '../menu/data';
import {
  captionWarnings,
  freeName,
  type Goal,
  hobartParts,
  linkFor,
  MAX_PHOTOS,
  MAX_TRIES,
  PREFIX,
  sameText,
  slug,
  suggestedTime,
  tagged,
  textWarnings,
} from './checks';
import { configModel, configShape, findPost, loadFbConfig, loadPosts, loadSeedRows, loadShop, type Shop, takenNames } from './data';
import {
  ASPECT,
  base64ToBlob,
  composePhoto,
  downloadPicture,
  loadFont,
  openPicture,
  previewBase64,
  uploadPostImage,
  withLogo,
} from './images';
import { findStore, type Generated, type PostRow, promotionLine, promotionLive } from './planning';
import {
  checkTask,
  dishLabel,
  drawingBrief,
  IMAGE_CHECK_SCHEMA,
  type ImageCheck,
  menuLabel,
  photoCheckTask,
  STYLE_LABEL,
} from './prompts';
import { type MadeImage, madeImage, promotionsAllowed, rememberImage } from './state';
import type {
  composePhotoImageInput,
  drawPostImageInput,
  rejectPostDraftInput,
  savePostDraftInput,
  updatePostDraftInput,
} from './tools';

const CHECK_TOKENS = 6_000;
const WAITING = ['draft', 'publishing', 'scheduled', 'published', 'unknown'];

// ---------------------------------------------------------------------------
// Checking an image
// ---------------------------------------------------------------------------

async function checkImage(
  context: ToolContext,
  purpose: 'image-check' | 'photo-check',
  pictures: string[],
  task: string,
): Promise<{ check: ImageCheck; usd: number }> {
  const config = await loadFbConfig();
  const content = [
    ...pictures.map((url) => ({ type: 'image' as const, source: { type: 'url' as const, url } })),
    { type: 'text' as const, text: task },
  ];
  try {
    const { message, costUsd } = await runTask(
      {
        purpose,
        conversationId: context.conversationId,
        scope: context.scope,
        model: configModel(config, 'check_model'),
        effort: 'low',
        maxTokens: CHECK_TOKENS,
        messages: [{ role: 'user', content } as AiMessage],
        outputSchema: IMAGE_CHECK_SCHEMA as unknown as Record<string, unknown>,
      },
      context.signal,
    );
    context.reportCost(costUsd);
    const check = taskJson<ImageCheck>(message);
    return {
      check: { words: String(check.words ?? ''), problems: check.problems ?? [], remarks: check.remarks ?? [] },
      usd: costUsd,
    };
  } catch (err) {
    if (context.signal.aborted) throw err;
    const reason = err instanceof Error ? err.message : String(err);
    return { check: { words: '', problems: [], remarks: [`The image could not be checked, so look at it closely. ${reason}`] }, usd: 0 };
  }
}

function imageReport(made: MadeImage, extra: string[] = []): string {
  const lines = [`${made.id}: ${made.image.width}x${made.image.height}, ${made.kind === 'drawn' ? `try ${made.tries} of ${MAX_TRIES}` : 'from menu photos'}.`];
  if (made.words) lines.push(`Words the check read: ${made.words}`);
  lines.push(made.problems.length ? `Problems:\n${made.problems.map((item) => `- ${item}`).join('\n')}` : 'Problems: none.');
  if (made.remarks.length) lines.push(`Remarks for the owner:\n${made.remarks.map((item) => `- ${item}`).join('\n')}`);
  lines.push(...extra);
  return lines.join('\n');
}

// ---------------------------------------------------------------------------
// draw_post_image
// ---------------------------------------------------------------------------

export async function drawPostImage(input: z.output<typeof drawPostImageInput>, context: ToolContext): Promise<ToolResult> {
  const earlier = input.redraw_of ? madeImage(context.conversationId, input.redraw_of) : undefined;
  if (input.redraw_of && !earlier) throw new ToolInputError(`${input.redraw_of} was not made in this chat.`);
  const tries = earlier ? earlier.tries + 1 : 1;
  if (tries > MAX_TRIES) {
    throw new ToolInputError(
      `That would be try ${tries}: ${MAX_TRIES} tries is the most for one image. Save the best one and tell the admin what to look at.`,
    );
  }
  const [config, shop, seedRows] = await Promise.all([loadFbConfig(), loadShop(), loadSeedRows()]);
  const shape = input.shape ?? configShape(config);
  const seeds = new Map(seedRows.map((seed) => [seed.id, seed]));
  const usable = (id: string) => {
    const seed = seeds.get(id);
    return seed?.image_url && seed.description && !seed.description.has_people && !seed.skipped ? seed : null;
  };

  // References as in fbposter's _draw: 2 menu photos, old dish pictures up to 3 in all, 2 style pictures.
  const dishes = [...new Set(input.product_ids)].map((id) => shop.dishes.find((dish) => dish.id === id)).filter(Boolean);
  const menu = dishes.filter((dish) => dish!.photo).slice(0, 2);
  const room = Math.max(0, 3 - menu.length);
  const old = [...new Set(input.dish_pictures)].map(usable).filter(Boolean).slice(0, room);
  const styles = [...new Set(input.style_pictures)].map(usable).filter(Boolean).slice(0, 2);
  const guides = [
    ...menu.map((dish) => ({ url: dish!.photo, label: menuLabel(dish!.name) })),
    ...old.map((seed) => ({ url: seed!.image_url!, label: dishLabel(seed!.description!.dishes) })),
  ];
  const references = [
    ...guides.map((guide) => ({ ...guide, role: 'style' as const })),
    ...styles.map((seed) => ({ url: seed!.image_url!, label: STYLE_LABEL, role: 'style' as const })),
  ];

  const drawn = await generateImage(
    {
      conversationId: context.conversationId,
      scope: context.scope,
      prompt: drawingBrief({
        imageBrief: input.image_brief,
        imageWords: input.image_words,
        corner: input.logo_corner,
        rejected: earlier?.problems ?? [],
      }),
      references,
      aspectRatio: ASPECT[shape],
    },
    context.signal,
  );
  context.reportCost(drawn.costUsd);

  const picture = await openPicture(base64ToBlob(drawn.imageBase64, drawn.mimeType));
  const canvas = await withLogo(picture, input.logo_corner);
  picture.close();
  const image = await uploadPostImage(canvas, true);
  const { check, usd } = await checkImage(
    context,
    'image-check',
    [...guides.map((guide) => guide.url), image.url],
    checkTask({ dishPictures: guides.length, imageBrief: input.image_brief, imageWords: input.image_words, corner: input.logo_corner }),
  );
  const remarks = [...check.remarks];
  if (!guides.length) remarks.push('No photo of this dish was used as a guide. Check the food closely.');

  const made = rememberImage(context.conversationId, {
    image,
    kind: 'drawn',
    topic: input.topic,
    tries,
    problems: check.problems,
    remarks,
    words: check.words,
    imageWords: input.image_words,
    imageBrief: input.image_brief,
    corner: input.logo_corner,
    shape,
    productIds: input.product_ids,
    dishPictures: old.map((seed) => seed!.id),
    stylePictures: styles.map((seed) => seed!.id),
    model: drawn.model,
    usd: drawn.costUsd + usd + (earlier?.usd ?? 0),
  });

  const skipped = [
    ...input.product_ids.filter((id) => !menu.some((dish) => dish!.id === id)).map((id) => `#${id} has no menu photo to guide the drawing.`),
    ...input.dish_pictures.filter((id) => !usable(id)).map((id) => `${id} cannot be used (unknown, no image, or shows people).`),
  ];
  const next = check.problems.length
    ? tries < MAX_TRIES
      ? `Call draw_post_image again with redraw_of "${made.id}" and a brief that avoids the problems.`
      : 'This was the last try: use the best image and say what the owner should look at.'
    : `Use it in save_post_draft with image_ids ["${made.id}"].`;
  const text = [
    `Drew ${made.id} with ${drawn.model} ($${drawn.costUsd.toFixed(3)}) and checked it ($${usd.toFixed(3)}).`,
    imageReport(made, skipped.length ? [`Not used:\n${skipped.map((item) => `- ${item}`).join('\n')}`] : []),
    next,
    'A small copy:',
  ].join('\n');
  const preview = await previewBase64(canvas).catch(() => null);
  return {
    content: preview
      ? [
          { type: 'text', text },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: preview } },
        ]
      : text,
    summary: check.problems.length ? `Drew ${made.id}: ${check.problems.length} problem(s)` : `Drew ${made.id}`,
  };
}

// ---------------------------------------------------------------------------
// compose_photo_image
// ---------------------------------------------------------------------------

export async function composePhotoImage(input: z.output<typeof composePhotoImageInput>, context: ToolContext): Promise<ToolResult> {
  const [config, shop] = await Promise.all([loadFbConfig(), loadShop()]);
  const shape = input.shape ?? configShape(config);
  const wanted = input.format === 'photo' ? 1 : MAX_PHOTOS;
  const photos = [...new Set(input.product_ids)]
    .map((id) => shop.dishes.find((dish) => dish.id === id))
    .filter((dish) => dish?.photo)
    .slice(0, wanted);
  if (!photos.length) throw new ToolInputError('None of its dishes has a photo on the website.');
  const notes: string[] = [];
  if (input.format === 'photos' && photos.length === 1) notes.push('Only one of its dishes has a photo, so the post has one photo.');
  if (!(await loadFont())) notes.push('The typeface could not be loaded, so a system font was used. Check how the words look.');

  const uploaded = [];
  let first: HTMLCanvasElement | null = null;
  for (const [index, dish] of photos.entries()) {
    const picture = await openPicture(await downloadPicture(dish!.photo));
    const canvas = await composePhoto(picture, shape, index === 0 ? input.image_words : [], input.logo_corner);
    picture.close();
    uploaded.push(await uploadPostImage(canvas, false));
    first ??= canvas;
  }
  const { check, usd } = await checkImage(
    context,
    'photo-check',
    [uploaded[0].url],
    photoCheckTask({ dishes: photos.map((dish) => dish!.name), caption: input.caption, imageWords: input.image_words }),
  );
  const made = uploaded.map((image, index) =>
    rememberImage(context.conversationId, {
      image,
      kind: 'photo',
      topic: input.topic,
      tries: 1,
      problems: index === 0 ? check.problems : [],
      remarks: index === 0 ? [...check.remarks, ...notes] : [],
      words: index === 0 ? check.words : '',
      imageWords: index === 0 ? input.image_words : [],
      imageBrief: '',
      corner: input.logo_corner,
      shape,
      productIds: [photos[index]!.id],
      dishPictures: [],
      stylePictures: [],
      model: '',
      usd: index === 0 ? usd : 0,
    }),
  );
  const ids = made.map((image) => image.id);
  const text = [
    `Made ${ids.join(', ')} from the menu photos of ${photos.map((dish) => dish!.name).join(', ')} and checked the first ($${usd.toFixed(3)}).`,
    imageReport(made[0]),
    `Use them in save_post_draft with image_ids ${JSON.stringify(ids)}.`,
    'A small copy of the first:',
  ].join('\n');
  const preview = first ? await previewBase64(first).catch(() => null) : null;
  return {
    content: preview
      ? [
          { type: 'text', text },
          { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: preview } },
        ]
      : text,
    summary: `Made ${ids.length} image${ids.length === 1 ? '' : 's'} from menu photos`,
  };
}

// ---------------------------------------------------------------------------
// Drafts
// ---------------------------------------------------------------------------

function proposalResult(set: ChangeSet, context: ToolContext, extra: string[]): ToolResult {
  const row = set.rows[0];
  const lines: string[] = [];
  if (context.autoApply) {
    lines.push(
      row?.status === 'applied'
        ? `Proposal P${set.number} was applied automatically (Auto-apply is on).`
        : `Proposal P${set.number} failed: ${row?.error ?? 'unknown error'}`,
    );
  } else {
    lines.push(`Proposal P${set.number} is waiting for the admin, who applies or rejects it in the chat. Nothing has changed yet.`);
  }
  if (row?.warnings.length) lines.push('Warnings shown to the admin:', ...row.warnings.map((warning) => `- ${warning}`));
  lines.push(...extra);
  return {
    content: lines.join('\n'),
    summary: context.autoApply ? `Applied P${set.number}` : `Proposed P${set.number}`,
    proposalId: set.proposalId,
  };
}

function imagesFor(context: ToolContext, ids: string[]): MadeImage[] {
  return ids.map((id) => {
    const made = madeImage(context.conversationId, id);
    if (!made) throw new ToolInputError(`${id} was not made in this chat. Make the image again.`);
    return made;
  });
}

const POST_TYPE = { ai: 'photo', photo: 'photo', photos: 'photos', link: 'link' } as const;

function checkImageCount(format: keyof typeof POST_TYPE, images: MadeImage[]): void {
  if (format === 'ai' && (images.length !== 1 || images[0].kind !== 'drawn')) {
    throw new ToolInputError('A post with a drawn image takes exactly 1 image from draw_post_image.');
  }
  if (format === 'photo' && (images.length !== 1 || images[0].kind !== 'photo')) {
    throw new ToolInputError('A photo post takes exactly 1 image from compose_photo_image.');
  }
  if (format === 'photos' && (images.length < 2 || images.some((image) => image.kind !== 'photo'))) {
    throw new ToolInputError(`A post with several photos takes 2 to ${MAX_PHOTOS} images from compose_photo_image.`);
  }
  if (format === 'link' && images.length) throw new ToolInputError('A link post has no images: Facebook shows the page\'s own picture.');
}

function imageWarnings(images: MadeImage[]): string[] {
  return images.flatMap((made) => [
    ...made.problems.map((problem) => (made.kind === 'drawn' ? `The image still has a problem: ${problem}` : `Check the image: ${problem}`)),
    ...made.remarks,
  ]);
}

/** What the admin asked for, which may mention offers, times and numbers the post can then use. */
function requestText(context: ToolContext, shop: Shop): string {
  const lines = [...context.adminMessages];
  if (promotionsAllowed(context.conversationId)) {
    lines.push(...shop.promotions.filter((promotion) => promotionLive(promotion, new Date())).map(promotionLine));
  }
  return lines.join('\n');
}

function duplicateOf(caption: string, posts: PostRow[], except?: string): PostRow | undefined {
  return posts.find((post) => post.id !== except && WAITING.includes(post.status) && sameText(post.caption, caption));
}

export async function savePostDraft(input: z.output<typeof savePostDraftInput>, context: ToolContext): Promise<ToolResult> {
  const images = imagesFor(context, input.image_ids);
  checkImageCount(input.format, images);
  const [shop, posts] = await Promise.all([loadShop(), loadPosts()]);
  const same = duplicateOf(input.caption, posts);
  if (same) throw new ToolInputError(`${same.name} (${same.status}) already has this exact text. Write a different post.`);

  let store = null;
  if (input.store.trim()) {
    const found = findStore(shop.stores, input.store);
    if (found.length !== 1) throw new ToolInputError(`"${input.store}" is not one store. Use a name from <stores>.`);
    store = found[0];
  }
  const dishes = input.product_ids.map((id) => shop.dishes.find((dish) => dish.id === id)).filter((dish) => dish !== undefined);
  const { link, problems } = linkFor({ wanted: input.link, goal: input.goal, dishes, store, site: shop.site });
  if (input.format === 'link' && !link) throw new ToolInputError('A link post needs a page of our website in `link`.');

  const now = new Date();
  const base = `${PREFIX}${hobartParts(now).date}-${slug(input.topic)}`;
  const name = freeName(input.topic, now, await takenNames(base));
  const request = requestText(context, shop);
  const drawn = images.find((image) => image.kind === 'drawn');
  const warnings = [
    ...problems,
    ...imageWarnings(images),
    ...textWarnings(input.caption, input.image_words, request, shop.site),
    ...captionWarnings(input.caption, input.goal, { linkCard: input.format === 'link' }),
  ];
  const suggested = suggestedTime(input.suggested_time, now);
  const generated: Generated = {
    topic: input.topic,
    trend: input.trend,
    trend_source: input.trend_source,
    why: input.why,
    request: context.adminMessages.join('\n').slice(0, 2000),
    format: input.format,
    goal: input.goal,
    store: store?.name ?? '',
    product_ids: dishes.map((dish) => dish.id),
    link,
    caption: input.caption.trim(),
    alt_openings: input.alt_openings.map((line) => line.split(/\s+/).filter(Boolean).join(' ')).filter(Boolean).slice(0, 2),
    suggested_time: suggested?.toISOString() ?? null,
    image_words: input.format === 'link' ? [] : input.image_words,
    image_brief: drawn?.imageBrief ?? '',
    dish_pictures: drawn?.dishPictures ?? [],
    style_pictures: drawn?.stylePictures ?? [],
    tries: drawn?.tries ?? 1,
    warnings,
    usd: Math.round(images.reduce((total, image) => total + image.usd, 0) * 1000) / 1000,
    claude_model: '',
    image_model: drawn?.model ?? '',
  };
  const after = {
    name,
    status: 'draft',
    post_type: POST_TYPE[input.format],
    caption: input.caption.trim(),
    link: input.format === 'link' ? tagged(link, name, shop.site) : null,
    images: images.map((made) => made.image),
    schedule_at: null,
    generated,
    origin: 'admin',
    conversation_id: context.conversationId,
  };
  const set = await context.propose({
    tool: 'save_post_draft',
    summary: input.summary,
    rows: [{ table: 'fb_posts', kind: 'insert', recordId: '', label: name, before: null, after, warnings, revalidateTags: [] }],
  });
  return proposalResult(set, context, [
    `Name: ${name}${link ? `\nLink: ${link}` : ''}${suggested ? `\nSuggested time: ${suggested.toISOString()}` : ''}`,
    'Once applied it waits on the Facebook posts page, where a person checks it and publishes or schedules it. You cannot publish.',
  ]);
}

async function editablePost(reference: string): Promise<PostRow> {
  const post = await findPost(reference);
  if (!post) throw new ToolInputError(`There is no post ${reference}.`);
  if (!['draft', 'failed'].includes(post.status)) {
    throw new ToolInputError(`${post.name} is ${post.status}, so it can no longer be changed here.`);
  }
  return post;
}

export async function updatePostDraft(input: z.output<typeof updatePostDraftInput>, context: ToolContext): Promise<ToolResult> {
  const post = await editablePost(input.post);
  const [shop, posts] = await Promise.all([loadShop(), loadPosts()]);
  const generated: Generated = { ...(post.generated ?? {}) };
  const after: Record<string, unknown> = {};
  const warnings: string[] = [];
  const format = (generated.format as keyof typeof POST_TYPE | undefined) ?? (post.post_type === 'link' ? 'link' : post.post_type === 'photos' ? 'photos' : 'photo');
  const goal: Goal = input.goal ?? (generated.goal as Goal | undefined) ?? 'engage';

  if (input.caption !== undefined) {
    const same = duplicateOf(input.caption, posts, post.id);
    if (same) throw new ToolInputError(`${same.name} (${same.status}) already has this exact text.`);
    after.caption = input.caption.trim();
    // The assistant's own text: owner edits are compared against what it wrote last.
    generated.caption = input.caption.trim();
  }
  if (input.link !== undefined) {
    const dishes = (generated.product_ids ?? []).map((id) => shop.dishes.find((dish) => dish.id === id)).filter((dish) => dish !== undefined);
    const store = generated.store ? findStore(shop.stores, generated.store)[0] ?? null : null;
    const { link, problems } = linkFor({ wanted: input.link, goal, dishes, store, site: shop.site });
    warnings.push(...problems);
    generated.link = link;
    if (post.post_type === 'link') {
      if (!link) throw new ToolInputError('A link post needs a page of our website.');
      after.link = tagged(link, post.name, shop.site);
    }
  }
  if (input.image_ids !== undefined) {
    const images = imagesFor(context, input.image_ids);
    checkImageCount(format, images);
    after.images = images.map((made) => made.image);
    warnings.push(...imageWarnings(images));
    const drawn = images.find((image) => image.kind === 'drawn');
    if (drawn) Object.assign(generated, { image_brief: drawn.imageBrief, dish_pictures: drawn.dishPictures, style_pictures: drawn.stylePictures, tries: drawn.tries, image_model: drawn.model });
  }
  if (input.goal !== undefined) generated.goal = input.goal;
  if (input.alt_openings !== undefined) generated.alt_openings = input.alt_openings.slice(0, 2);
  if (input.suggested_time !== undefined) generated.suggested_time = suggestedTime(input.suggested_time, new Date())?.toISOString() ?? null;

  const caption = (after.caption as string | undefined) ?? post.caption;
  warnings.push(
    ...textWarnings(caption, generated.image_words ?? [], requestText(context, shop), shop.site),
    ...captionWarnings(caption, goal, { linkCard: post.post_type === 'link' }),
  );
  if (post.generated) {
    generated.warnings = warnings;
    after.generated = generated;
  }
  if (!Object.keys(after).length) throw new ToolInputError('Nothing to change.');
  const before = Object.fromEntries(Object.keys(after).map((key) => [key, (post as unknown as Record<string, unknown>)[key] ?? null]));
  const set = await context.propose({
    tool: 'update_post_draft',
    summary: input.summary,
    rows: [{ table: 'fb_posts', kind: 'update', recordId: post.id, label: post.name, before, after, warnings, revalidateTags: [] }],
  });
  return proposalResult(set, context, []);
}

export async function rejectPostDraft(input: z.output<typeof rejectPostDraftInput>, context: ToolContext): Promise<ToolResult> {
  const post = await editablePost(input.post);
  const set = await context.propose({
    tool: 'reject_post_draft',
    summary: input.summary,
    rows: [
      {
        table: 'fb_posts',
        kind: 'update',
        recordId: post.id,
        label: post.name,
        before: { status: post.status, reject_reason: post.reject_reason, rejected_at: post.rejected_at },
        after: { status: 'rejected', reject_reason: input.reason.trim(), rejected_at: new Date().toISOString() },
        warnings: [],
        revalidateTags: [],
      },
    ],
  });
  return proposalResult(set, context, []);
}
