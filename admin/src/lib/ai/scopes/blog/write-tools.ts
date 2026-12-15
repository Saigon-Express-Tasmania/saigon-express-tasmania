/**
 * Write tools of the "Blog & SEO" scope. None writes directly: each checks its input against the
 * live data and proposes the change (see blog-apply.ts for posts; keyword rows use the generic
 * insert/update path). A draft that fails a check is sent back to the model, not proposed.
 */
import type { z } from 'zod';
import { photoPlaceholder, type PostAfter } from '../../blog-apply';
import type { ChangeRow, ChangeSet, ToolContext, ToolResult } from '../../types';
import { cleanTags, cutExcerpt, normaliseLink, uniqueSlug } from '../../../../../../supabase/functions/_shared/blog/article.ts';
import {
  keywordsCompete,
  needsResearch,
  normalizeKeyword,
  parseSeason,
  type KeywordRow,
} from '../../../../../../supabase/functions/_shared/seo/keywords.ts';
import {
  ToolInputError,
  forgetSiteContext,
  loadKeywords,
  loadPost,
  loadPosts,
  loadSiteContext,
  postStatus,
  type PostRow,
} from './data';
import { checkStoredPost, planPhotos, postTypeFor, renderAndCheck, resolvePhotos, type PhotoChoice } from './post-build';
import { collectSourceUrls } from './sources';
import type {
  addKeywordsInput,
  createBlogPostInput,
  setBlogPostStatusInput,
  updateBlogPostInput,
  updateKeywordsInput,
} from './tools';

type NewRow = Omit<ChangeRow, 'key' | 'status'>;

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

function proposalResult(set: ChangeSet, context: ToolContext, notes: string[] = [], skipped: string[] = []): ToolResult {
  const lines: string[] = [];
  const count = plural(set.rows.length, 'change');
  const applied = set.rows.filter((row) => row.status === 'applied').length;
  const failed = set.rows.filter((row) => row.status === 'failed');
  const auto = context.autoApply && !set.manualOnly;
  if (auto) {
    lines.push(`Proposal P${set.number} (${count}) was applied automatically (Auto-apply is on): ${applied} applied, ${failed.length} failed.`);
  } else {
    lines.push(
      `Proposal P${set.number} (${count}) is waiting for the admin, who applies or rejects it in the chat.${
        set.manualOnly ? ' Auto-apply never applies this kind of change.' : ''
      } Nothing has changed yet.`,
    );
  }
  if (failed.length) lines.push('Failed:', ...failed.map((row) => `- ${row.label}: ${row.error ?? 'unknown error'}`));
  const warnings = set.rows.flatMap((row) => row.warnings.map((warning) => `- ${row.label}: ${warning}`));
  if (warnings.length) lines.push('Warnings shown to the admin:', ...warnings);
  if (skipped.length) lines.push('Skipped:', ...skipped.map((note) => `- ${note}`));
  lines.push(...notes);
  return {
    content: lines.join('\n'),
    summary: auto
      ? `Applied ${plural(applied, 'change')} (P${set.number})${failed.length ? `, ${failed.length} failed` : ''}`
      : `Proposed ${count} (P${set.number})`,
    proposalId: set.proposalId,
  };
}

function fixList(errors: string[], warnings: string[], intro: string): ToolResult {
  const lines = [intro, 'Fix these and call the tool again:', ...errors.map((e) => `- ${e}`)];
  if (warnings.length) lines.push('Also worth fixing:', ...warnings.map((w) => `- ${w}`));
  return { content: lines.join('\n'), isError: true, summary: `Needs ${plural(errors.length, 'fix', 'fixes')}` };
}

const postKeywordOf = (post: PostRow) => post.primary_keyword || post.generated_keyword || '';

/** Same keyword on another post: an error. A close one: a warning. */
function keywordClashes(keyword: string, posts: PostRow[], selfId?: number): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const norm = normalizeKeyword(keyword);
  for (const post of posts) {
    if (post.id === selfId) continue;
    const other = postKeywordOf(post);
    if (!other) continue;
    if (normalizeKeyword(other) === norm) {
      errors.push(
        `Post #${post.id} "${post.title}" (${postStatus(post)}) already targets "${other}". Choose another keyword, or improve that post with update_blog_post.`,
      );
    } else if (keywordsCompete(other, keyword)) {
      warnings.push(`Close to post #${post.id} "${post.title}" ("${other}"): make sure they answer different searches, and link each other.`);
    }
  }
  return { errors, warnings };
}

/** The sources the post may cite: only pages this chat really searched or fetched. */
function checkSources(
  sources: Array<{ url: string; title: string }>,
  context: ToolContext,
): { allowed: Array<{ url: string; title: string }>; errors: string[] } {
  const seen = collectSourceUrls(context.messages());
  const allowed: Array<{ url: string; title: string }> = [];
  const unseen: string[] = [];
  const done = new Set<string>();
  for (const source of sources) {
    const url = normaliseLink(source.url);
    if (done.has(url)) continue;
    done.add(url);
    if (seen.has(url)) allowed.push({ url: source.url, title: source.title });
    else unseen.push(source.url);
  }
  const errors = unseen.length
    ? [
        `These sources were not in this chat's web search or fetch results: ${unseen.slice(0, 6).join(', ')}. Cite and link only pages you searched or fetched here (web_fetch a page first if needed).`,
      ]
    : [];
  return { allowed, errors };
}

function photoChoices(
  cover: { photo: string; alt: string } | null | undefined,
  inline: Array<{ slot: number; photo: string; alt: string }>,
): { choices: PhotoChoice[]; errors: string[] } {
  const errors: string[] = [];
  const choices: PhotoChoice[] = [];
  if (cover) choices.push({ role: 'cover', photo: cover.photo, alt: cover.alt });
  const slots = new Set<number>();
  for (const photo of inline) {
    if (slots.has(photo.slot)) errors.push(`Two inline photos use slot ${photo.slot}.`);
    slots.add(photo.slot);
    if (cover && photo.photo.trim() === cover.photo.trim()) errors.push(`${photo.photo} is the cover photo: use a different photo inline.`);
    choices.push({ role: 'inline', slot: photo.slot, photo: photo.photo, alt: photo.alt });
  }
  return { choices, errors };
}

function relatedErrors(ids: number[], posts: PostRow[], selfId?: number): string[] {
  const now = Date.now();
  const published = new Set(posts.filter((post) => postStatus(post, now) === 'published').map((post) => post.id));
  const bad = ids.filter((id) => id === selfId || !published.has(id));
  return bad.length ? [`Related posts must be other published posts: ${bad.map((id) => `#${id}`).join(', ')} is not.`] : [];
}

// ---------------------------------------------------------------------------
// create_blog_post
// ---------------------------------------------------------------------------

export async function createBlogPost(
  input: z.output<typeof createBlogPostInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const [posts, site, keywords] = await Promise.all([
    loadPosts(),
    loadSiteContext(),
    input.keyword_id ? loadKeywords() : Promise.resolve([] as KeywordRow[]),
  ]);
  const keyword = input.primary_keyword.trim();
  const errors: string[] = [];
  const warnings: string[] = [];

  if (input.keyword_id) {
    const row = keywords.find((r) => r.id === input.keyword_id);
    if (!row) errors.push(`There is no keyword row ${input.keyword_id}.`);
    else if (row.normalized !== normalizeKeyword(keyword)) {
      warnings.push(`The post's keyword "${keyword}" differs from keyword row ${row.id} ("${row.keyword}").`);
    }
  }
  const clashes = keywordClashes(keyword, posts);
  errors.push(...clashes.errors);
  warnings.push(...clashes.warnings);
  const sources = checkSources(input.sources, context);
  errors.push(...sources.errors);
  errors.push(...relatedErrors(input.related_post_ids, posts));
  const photos = photoChoices(input.cover, input.inline_photos);
  errors.push(...photos.errors);
  if (errors.length) return fixList(errors, warnings, 'The draft was not proposed.');

  const found = await resolvePhotos(photos.choices, site, context.signal);
  const plan = planPhotos(photos.choices, found);
  const tags = cleanTags(input.tags);
  const { render, report } = renderAndCheck({
    markdown: input.content_markdown,
    site,
    title: input.title.trim(),
    excerpt: input.excerpt.trim(),
    category: input.category,
    tags,
    primaryKeyword: keyword,
    postType: input.post_type,
    photos: plan.photos,
    coverCreditHtml: plan.coverCreditHtml,
    allowedExternal: new Set(sources.allowed.map((s) => normaliseLink(s.url))),
    hasCover: !!plan.cover,
    alts: photos.choices.map((choice) => choice.alt),
    photoSlotsGiven: input.inline_photos.map((photo) => photo.slot),
  });
  if (report.errors.length) {
    return fixList(report.errors, [...warnings, ...report.warnings], `The draft was not proposed (${report.wordCount} words).`);
  }

  let excerpt = input.excerpt.trim();
  if (excerpt.length > 160) {
    excerpt = cutExcerpt(excerpt);
    warnings.push('The excerpt was cut to 160 characters.');
  }
  const slug = uniqueSlug(input.title, posts.map((post) => post.slug));
  const allWarnings = [...warnings, ...report.warnings];
  const after: PostAfter = {
    slug,
    title: input.title.trim(),
    excerpt,
    content: render.html,
    category: input.category,
    featured_image_url: plan.cover ? photoPlaceholder(plan.cover.key) : null,
    tags,
    primary_keyword: keyword,
    is_published: false,
    published_at: null,
    show_wholesale_cta: input.show_wholesale_cta,
    reference: {
      uploaded: [],
      generated: {
        by: 'admin-ai',
        conversationId: context.conversationId,
        interactionId: context.interactionId,
        type: input.post_type,
        keyword,
        keywordId: input.keyword_id ?? null,
        secondaryKeywords: input.secondary_keywords,
        sources: sources.allowed,
        photos: plan.drafts.map(({ key, role, slot }) => ({ key, role, ...(slot != null ? { slot } : {}) })),
        wordCount: report.wordCount,
        internalLinks: render.internalLinks,
        warnings: allWarnings,
        generatedAt: new Date().toISOString(),
      },
    },
    related_post_ids: input.related_post_ids,
    _photos: plan.drafts,
  };
  const set = await context.propose({
    tool: 'create_blog_post',
    summary: input.summary,
    rows: [
      {
        table: 'blog_posts',
        kind: 'post',
        recordId: '',
        label: after.title as string,
        before: null,
        after,
        warnings: allWarnings,
        revalidateTags: [],
      },
    ],
  });
  return proposalResult(set, context, [
    `Draft "${after.title}" at /news/${slug}: ${report.wordCount} words, ${plural(render.internalLinks.length, 'internal link')}, ${plural(plan.drafts.length, 'photo')}. Applying it saves a draft; publishing is a separate step (set_blog_post_status) when the admin asks.`,
  ]);
}

// ---------------------------------------------------------------------------
// update_blog_post
// ---------------------------------------------------------------------------

const POST_FIELDS = ['title', 'excerpt', 'category', 'tags', 'primary_keyword', 'slug', 'show_wholesale_cta'] as const;

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function updateBlogPost(
  input: z.output<typeof updateBlogPostInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const [post, posts, site] = await Promise.all([loadPost({ id: input.id }), loadPosts(), loadSiteContext()]);
  if (!post) throw new ToolInputError(`There is no post #${input.id}.`);
  const set = input.set;
  const status = postStatus(post);
  const generated = (post.reference?.generated ?? {}) as { keyword?: string; type?: string; sources?: Array<{ url: string }> };
  const errors: string[] = [];
  const warnings: string[] = [];

  if (set.slug !== undefined && set.slug !== post.slug) {
    if (status !== 'draft') errors.push('A published or scheduled post keeps its address (slug): links and Google point at it.');
    else if (posts.some((p) => p.slug === set.slug && p.id !== post.id)) errors.push(`The slug "${set.slug}" is already used.`);
  }
  const keyword = (set.primary_keyword ?? post.primary_keyword ?? generated.keyword ?? '').trim();
  if (set.primary_keyword !== undefined && normalizeKeyword(set.primary_keyword) !== normalizeKeyword(post.primary_keyword ?? '')) {
    const clashes = keywordClashes(set.primary_keyword, posts, post.id);
    errors.push(...clashes.errors);
    warnings.push(...clashes.warnings);
  }
  if (set.related_post_ids) errors.push(...relatedErrors(set.related_post_ids, posts, post.id));
  const sources = checkSources(set.sources ?? [], context);
  errors.push(...sources.errors);
  const newInline = set.inline_photos ?? [];
  if (newInline.length && set.content_markdown === undefined) {
    errors.push('New inline photos need content_markdown with their {{photo:N}} lines.');
  }
  const coverChoice = set.cover === undefined ? undefined : set.cover;
  const photos = photoChoices(coverChoice ?? null, newInline);
  errors.push(...photos.errors);
  if (errors.length) return fixList(errors, warnings, 'The changes were not proposed.');

  const found = await resolvePhotos(photos.choices, site, context.signal);
  const plan = planPhotos(photos.choices, found);

  // The post as it is, and as it would be.
  const old = checkStoredPost(post, site, { generatedKeyword: generated.keyword, generatedType: generated.type });
  const bodyChanges = set.content_markdown !== undefined || set.cover !== undefined;
  const title = (set.title ?? post.title).trim();
  const excerptRaw = (set.excerpt ?? post.excerpt ?? '').trim();
  const category = set.category ?? post.category;
  const tags = set.tags ? cleanTags(set.tags) : (post.tags ?? []);
  const allowedExternal = new Set([
    ...old.render.externalLinks.map((url) => normaliseLink(url)),
    ...sources.allowed.map((s) => normaliseLink(s.url)),
  ]);
  const next = renderAndCheck({
    markdown: set.content_markdown ?? old.parsed.markdown,
    site,
    title,
    excerpt: excerptRaw,
    category,
    tags,
    primaryKeyword: keyword,
    postType: set.post_type ?? postTypeFor(category, generated.type),
    photos: plan.photos,
    images: old.parsed.images,
    coverCreditHtml: set.cover === undefined ? old.parsed.coverCreditHtml : plan.coverCreditHtml,
    allowedExternal,
    hasCover: set.cover === undefined ? !!post.featured_image_url : !!set.cover,
    alts: photos.choices.map((choice) => choice.alt),
    photoSlotsGiven: newInline.map((photo) => photo.slot),
  });
  // The kind of problem, not its details: fewer broken links or more words is not a new error.
  const kindOf = (message: string) => message.replace(/:.*$/s, '').replace(/\d[\d,]*/g, '#');
  const oldKinds = new Set(old.report.errors.map(kindOf));
  const newErrors = next.report.errors.filter((e) => !oldKinds.has(kindOf(e)));
  if (newErrors.length) {
    return fixList(newErrors, [...warnings, ...next.report.warnings], 'The changes were not proposed.');
  }
  const stillFailing = next.report.errors.filter((e) => oldKinds.has(kindOf(e)));
  warnings.push(...stillFailing.map((e) => `Still: ${e}`));
  warnings.push(...next.report.warnings.filter((w) => !old.report.warnings.includes(w)));

  // Only what changes.
  const after: PostAfter = {};
  const before: Record<string, unknown> = {};
  const current = post as unknown as Record<string, unknown>;
  const wanted: Record<string, unknown> = {
    title: set.title !== undefined ? title : undefined,
    excerpt: set.excerpt !== undefined ? (excerptRaw.length > 160 ? cutExcerpt(excerptRaw) : excerptRaw) : undefined,
    category: set.category,
    tags: set.tags ? tags : undefined,
    primary_keyword: set.primary_keyword !== undefined ? set.primary_keyword.trim() : undefined,
    slug: set.slug,
    show_wholesale_cta: set.show_wholesale_cta,
  };
  if (set.excerpt !== undefined && excerptRaw.length > 160) warnings.push('The excerpt was cut to 160 characters.');
  for (const field of POST_FIELDS) {
    const value = wanted[field];
    if (value === undefined || same(value, current[field])) continue;
    after[field] = value;
    before[field] = current[field] ?? null;
  }
  if (bodyChanges && next.render.html !== post.content) {
    after.content = next.render.html;
    before.content = post.content;
  }
  if (set.cover !== undefined) {
    const url = plan.cover ? photoPlaceholder(plan.cover.key) : null;
    if (url !== post.featured_image_url) {
      after.featured_image_url = url;
      before.featured_image_url = post.featured_image_url;
    }
  }
  if (set.related_post_ids && !same(set.related_post_ids, post.related_post_ids)) {
    after.related_post_ids = set.related_post_ids;
    before.related_post_ids = post.related_post_ids;
  }
  if (!Object.keys(after).length) {
    return { content: 'Nothing to change: the post already has these values.', summary: 'Nothing to change' };
  }
  after._photos = plan.drafts;

  const proposal = await context.propose({
    tool: 'update_blog_post',
    summary: input.summary,
    rows: [
      {
        table: 'blog_posts',
        kind: 'post',
        recordId: String(post.id),
        label: post.title,
        before,
        after,
        warnings,
        revalidateTags: status === 'draft' ? [] : ['blog-posts'],
      },
    ],
  });
  if (status !== 'draft') forgetSiteContext();
  return proposalResult(proposal, context, [`${next.report.wordCount} words after the change.`]);
}

// ---------------------------------------------------------------------------
// set_blog_post_status
// ---------------------------------------------------------------------------

export async function setBlogPostStatus(
  input: z.output<typeof setBlogPostStatusInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const [post, site] = await Promise.all([loadPost({ id: input.id }), loadSiteContext()]);
  if (!post) throw new ToolInputError(`There is no post #${input.id}.`);
  const now = Date.now();
  const status = postStatus(post, now);
  let after: Record<string, unknown>;

  if (input.action === 'unpublish') {
    if (status === 'draft') return { content: 'The post is already a draft.', summary: 'Nothing to change' };
    after = { is_published: false };
  } else if (input.action === 'publish') {
    if (status === 'published') return { content: 'The post is already published.', summary: 'Nothing to change' };
    const keepDate = post.published_at && Date.parse(post.published_at) <= now;
    after = { is_published: true, published_at: keepDate ? post.published_at : new Date(now).toISOString() };
  } else {
    const at = Date.parse(input.publish_at ?? '');
    if (!input.publish_at || Number.isNaN(at)) throw new ToolInputError('Give publish_at as an ISO 8601 date and time with its offset.');
    if (at < now + 5 * 60 * 1000) throw new ToolInputError('publish_at must be in the future; use "publish" to publish now.');
    after = { is_published: true, published_at: new Date(at).toISOString() };
  }
  const before = Object.fromEntries(
    Object.keys(after).map((key) => [key, (post as unknown as Record<string, unknown>)[key] ?? null]),
  );

  const warnings: string[] = [];
  if (input.action !== 'unpublish') {
    const generated = (post.reference?.generated ?? {}) as { keyword?: string; type?: string };
    const { report } = checkStoredPost(post, site, { generatedKeyword: generated.keyword, generatedType: generated.type });
    warnings.push(...report.errors.map((e) => `Check: ${e}`));
    if (!post.featured_image_url) warnings.push('No cover photo.');
    if (input.action === 'schedule') {
      warnings.push('Scheduled posts appear when the website refreshes its post list after that time (within a few hours).');
    }
  }
  const proposal = await context.propose({
    tool: 'set_blog_post_status',
    summary: input.summary,
    manualOnly: true,
    rows: [
      {
        table: 'blog_posts',
        kind: 'update',
        recordId: String(post.id),
        label: post.title,
        before,
        after,
        warnings,
        revalidateTags: ['blog-posts'],
      },
    ],
  });
  forgetSiteContext();
  return proposalResult(proposal, context);
}

// ---------------------------------------------------------------------------
// Keywords
// ---------------------------------------------------------------------------

function seasonOf(
  start: number | null | undefined,
  end: number | null | undefined,
  notes: string,
): { season_start: number | null; season_end: number | null } {
  if (start != null || end != null) return { season_start: start ?? end ?? null, season_end: end ?? start ?? null };
  const parsed = parseSeason(notes);
  return { season_start: parsed?.start ?? null, season_end: parsed?.end ?? null };
}

export async function addKeywords(input: z.output<typeof addKeywordsInput>, context: ToolContext): Promise<ToolResult> {
  const rows = await loadKeywords();
  const taken = new Map(rows.map((row) => [`${row.normalized}|${row.language}`, row]));
  const proposed: NewRow[] = [];
  const skipped: string[] = [];
  for (const k of input.keywords) {
    const keyword = k.keyword.replace(/\s+/g, ' ').trim();
    const normalized = normalizeKeyword(keyword);
    const existing = taken.get(`${normalized}|${k.language}`);
    if (existing) {
      skipped.push(`"${keyword}": already in the list (id ${existing.id}${existing.status !== 'active' ? `, ${existing.status}` : ''}).`);
      continue;
    }
    const notes = k.notes.trim();
    const warnings: string[] = [];
    if (k.target_page === '/news') {
      const close = rows.find(
        (row) => row.target_page === '/news' && row.language === k.language && keywordsCompete(row.keyword, keyword),
      );
      if (close) warnings.push(`Close to blog keyword id ${close.id} "${close.keyword}".`);
    }
    const after = {
      keyword,
      normalized,
      language: k.language,
      keyword_group: k.keyword_group,
      category: k.category,
      priority: k.priority,
      target_page: k.target_page,
      notes,
      ...seasonOf(k.season_start, k.season_end, notes),
      needs_research: needsResearch(notes),
      status: 'active',
      source: 'assistant',
    };
    taken.set(`${normalized}|${k.language}`, { ...(after as unknown as KeywordRow), id: 0 });
    proposed.push({
      table: 'seo_keywords',
      kind: 'insert',
      recordId: '',
      label: keyword,
      before: null,
      after,
      warnings,
      revalidateTags: [],
    });
  }
  if (!proposed.length) {
    return { content: ['Nothing to propose.', 'Skipped:', ...skipped.map((s) => `- ${s}`)].join('\n'), summary: 'Nothing new' };
  }
  const set = await context.propose({ tool: 'add_keywords', summary: input.summary, rows: proposed });
  return proposalResult(set, context, [], skipped);
}

const KEYWORD_FIELDS = [
  'keyword',
  'keyword_group',
  'category',
  'priority',
  'target_page',
  'notes',
  'season_start',
  'season_end',
  'status',
] as const;

export async function updateKeywords(input: z.output<typeof updateKeywordsInput>, context: ToolContext): Promise<ToolResult> {
  const rows = await loadKeywords();
  const byId = new Map(rows.map((row) => [row.id, row]));
  const taken = new Map(rows.map((row) => [`${row.normalized}|${row.language}`, row.id]));
  const proposed: NewRow[] = [];
  const skipped: string[] = [];
  for (const change of input.changes) {
    const row = byId.get(change.id);
    if (!row) {
      skipped.push(`id ${change.id}: no such keyword.`);
      continue;
    }
    const wanted: Record<string, unknown> = { ...change.set };
    if (typeof wanted.keyword === 'string') {
      wanted.keyword = wanted.keyword.replace(/\s+/g, ' ').trim();
      const normalized = normalizeKeyword(wanted.keyword);
      const other = taken.get(`${normalized}|${row.language}`);
      if (other != null && other !== row.id) {
        skipped.push(`id ${row.id}: "${String(wanted.keyword)}" is already keyword id ${other}.`);
        continue;
      }
      wanted.normalized = normalized;
    }
    if (typeof wanted.notes === 'string') {
      wanted.notes = wanted.notes.trim();
      wanted.needs_research = needsResearch(wanted.notes);
      if (change.set.season_start === undefined && change.set.season_end === undefined) {
        Object.assign(wanted, seasonOf(null, null, wanted.notes as string));
      }
    } else if (change.set.season_start !== undefined || change.set.season_end !== undefined) {
      Object.assign(wanted, seasonOf(change.set.season_start ?? row.season_start, change.set.season_end ?? row.season_end, ''));
    }
    const current = row as unknown as Record<string, unknown>;
    const after: Record<string, unknown> = {};
    const before: Record<string, unknown> = {};
    for (const field of [...KEYWORD_FIELDS, 'normalized', 'needs_research'] as const) {
      if (!(field in wanted) || same(wanted[field], current[field])) continue;
      after[field] = wanted[field];
      before[field] = current[field] ?? null;
    }
    if (!Object.keys(after).length) {
      skipped.push(`id ${row.id} "${row.keyword}": already has these values.`);
      continue;
    }
    proposed.push({
      table: 'seo_keywords',
      kind: 'update',
      recordId: String(row.id),
      label: row.keyword,
      before,
      after,
      warnings: [],
      revalidateTags: [],
    });
  }
  if (!proposed.length) {
    return { content: ['Nothing to propose.', 'Skipped:', ...skipped.map((s) => `- ${s}`)].join('\n'), summary: 'Nothing to change' };
  }
  const set = await context.propose({ tool: 'update_keywords', summary: input.summary, rows: proposed });
  return proposalResult(set, context, [], skipped);
}
