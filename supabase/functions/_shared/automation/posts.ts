/**
 * The automation's blog runs: the weekly batch (blog_week), which queues one run per publishing slot,
 * and the steps that write one post (blog_post). See steps.ts. Runtime-neutral (Deno, Node).
 */
import {
  blogCandidates,
  type BlogContext,
  blogPostRow,
  type BlogPostRow,
  buildArticle,
  candidatesByKey,
  CATALOGUE_HEADING,
  checkPlanKeyword,
  generatedPosts,
  type PhotoGroup,
  pickCatalogue,
  planInput,
  postSlug,
  relatedPostIds,
  shownPhotos,
  stockPhotoGroups,
  type StoredPhoto,
  storePhotos,
  TYPES,
  usedPhotoKeys,
  writeLinks,
} from "../blog/pipeline.ts";
import { BRAND_BRIEF, WRITING_RULES } from "../blog/rules.generated.ts";
import {
  type Article,
  createBlogWriter,
  DEFAULT_MODEL,
  type Effort,
  type ImageBlock,
  type Plan,
  type Research,
  type Usage,
  writeMessages,
  type WrittenType,
} from "../blog/writer.ts";
import { readyStockProviders, type SeoSetup } from "../seo/config.ts";
import {
  catalogueCandidate,
  downloadPhoto,
  MIN_PHOTO_WIDTH,
  type PhotoCandidate,
  reportUnsplashDownload,
  searchPhotos,
  type StockOptions,
} from "../seo/stock-photos.ts";
import {
  blogSchedule,
  callLogger,
  checkBudget,
  type Deps,
  FinalError,
  type Json,
  loadContext,
  plural,
  requireClaude,
  type Run,
  type StepResult,
  stillRunning,
} from "./runs.ts";
import { publishSlots, slotTypes } from "./slots.ts";

/** reference.generated.by of the posts written here. */
export const AUTOMATION = "automation";

/** Bigger photos would be slow to copy and to show. */
const MAX_STORED_PHOTO_BYTES = 6 * 1024 * 1024;
const MAX_THUMB_BYTES = 1024 * 1024;
const THUMB_TIMEOUT_MS = 15_000;
const IMAGE_TYPES: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

// ---------------------------------------------------------------------------
// blog_week
// ---------------------------------------------------------------------------

export async function weekStep(deps: Deps, run: Run): Promise<StepResult> {
  const now = deps.now();
  const queue = deps.service.from("automation_runs").select("id, input, publish_at, parent_id, status").eq("kind", "blog_post");
  const { data, error: queueError } = await queue.or(`parent_id.eq.${run.id},status.in.(queued,running)`).order("id");
  if (queueError) throw new Error(`The queue could not be read: ${queueError.message}`);
  const posts = (data ?? []) as Array<Pick<Run, "input" | "publish_at" | "parent_id" | "status">>;
  // A retry after the posts were queued, but before this run was saved as done.
  const mine = posts.filter((p) => p.parent_id === run.id);
  if (mine.length) return { note: `${plural(mine.length, "post")} queued` };

  await checkBudget(deps);
  requireClaude(deps);
  const { options, nextRunAt } = await blogSchedule(deps);
  const ctx = await loadContext(deps);
  const written = generatedPosts(ctx);

  // Drafts don't hold a slot: the gap a failed post leaves at the end of a week is filled by the next batch.
  const dates = [
    ...written.filter((p) => p.reference.generated.by === AUTOMATION && p.is_published).map((p) => p.published_at),
    ...posts.map((p) => p.publish_at),
  ].filter((d): d is string => Boolean(d)).map((d) => Date.parse(d));
  const slots = publishSlots({
    now,
    lastPublishAt: dates.length ? new Date(Math.max(...dates)) : null,
    nextBatchAt: nextRunAt,
    everyDays: options.everyDays,
    publishTime: options.publishTime,
    count: run.input?.count,
  });
  if (!slots.length) return { note: "Nothing to write: posts are already scheduled until the next batch" };

  const types = slotTypes({
    last: posts.at(-1)?.input?.type ?? written[0]?.reference.generated.type,
    types: options.types,
    count: slots.length,
    seoLeft: blogCandidates(ctx, "seo", now).length,
  });
  if (!types.length) {
    throw new FinalError("No unused keyword is left for an article this month. Add some on the SEO Keywords page, or switch on recipes or news.");
  }
  const { error } = await deps.service.from("automation_runs").insert(
    types.map((type, i) => ({
      kind: "blog_post",
      trigger: run.trigger,
      input: { type, ...(run.input?.draft ? { draft: true } : {}) },
      publish_at: slots[i].toISOString(),
      parent_id: run.id,
      created_by: run.created_by,
    })),
  );
  if (error) throw new Error(`The posts could not be queued: ${error.message}`);
  return { note: `${plural(types.length, "post")} queued` };
}

// ---------------------------------------------------------------------------
// blog_post
// ---------------------------------------------------------------------------

type PostState = {
  usage: Usage;
  /** Set when the planned topic asked for research: the second plan keeps it. */
  keyword?: string;
  research?: Research;
  plan?: Plan;
  photos?: PhotoGroup[];
  article?: Article;
  /** What the checks found in the first draft. */
  problems?: string[];
  revised?: boolean;
  warnings?: string[];
};

export async function postStep(deps: Deps, run: Run, usage: Usage): Promise<StepResult> {
  const state = run.state as PostState;
  const type = run.input?.type as WrittenType;
  if (!TYPES.includes(type)) throw new FinalError(`Unknown post type "${type}".`);
  const { signal } = deps;
  const now = deps.now();
  const publishAt = run.publish_at && new Date(run.publish_at) > now ? new Date(run.publish_at) : now;
  // The second go at a step is lighter, in case the first ran out of time.
  const again = run.attempts > 1;
  const warn = (message: string) => {
    console.warn(`[automation] Run ${run.id}: ${message}`);
    state.warnings = [...(state.warnings ?? []), message].slice(-30);
  };

  if (!run.step) await checkBudget(deps);
  const writer = createBlogWriter({
    client: requireClaude(deps),
    brandBrief: BRAND_BRIEF,
    writingRules: WRITING_RULES,
    onCall: callLogger(deps, run),
  });
  const ctx = await loadContext(deps);

  const step = run.step || (type === "news" ? "research" : "plan");
  switch (step) {
    case "research": {
      state.research = await writer.research({
        type,
        keyword: state.keyword,
        existingPosts: ctx.posts,
        now,
        usage,
        signal,
        ...(again ? { maxSearches: 5, effort: "low" as Effort } : {}),
      });
      return { next: "plan", note: `${plural(state.research.sources.length, "source")} found` };
    }

    case "plan": {
      // The season, the dates and "today" are those of the day the post goes live, when people read it.
      const { candidates, input } = planInput(ctx, { type, now: publishAt, keyword: state.keyword });
      if (type === "seo" && !state.keyword && !candidates.length) {
        throw new FinalError("No unused keyword is left for an article this month. Add some on the SEO Keywords page.");
      }
      const plan = await writer.plan({ ...input, researchNotes: state.research?.notes, usage, signal });
      const chosen = checkPlanKeyword(ctx, plan, candidates);
      if (chosen.taken) {
        throw new Error(`"${plan.primary_keyword}" is already the keyword of /news/${chosen.taken.slug}.`);
      }
      for (const w of chosen.warnings) warn(w);
      const note = `"${plan.working_title}"`;
      // The topic asks for current facts: research it, then plan again with the notes.
      if (!state.research && chosen.row?.needs_research) {
        state.keyword = plan.primary_keyword;
        return { next: "research", note };
      }
      state.plan = plan;
      return { next: "photos", note };
    }

    case "photos":
      state.photos = await findPhotos(deps, ctx, state.plan!, warn);
      return { next: "write" };

    case "write":
    case "revise": {
      const plan = state.plan!;
      const candidateMap = candidatesByKey(state.photos ?? []);
      const images = new Map(
        await Promise.all([...candidateMap.values()].map(async (c) => [c.key, await thumbnail(c)] as const)),
      );
      const input = {
        type,
        now: publishAt,
        planResult: plan,
        researchNotes: state.research?.notes,
        photoGroups: shownPhotos(state.photos ?? [], images),
        existingPosts: ctx.posts,
        links: writeLinks(ctx, plan),
      };
      const options = { usage, signal, effort: again ? ("medium" as Effort) : undefined };
      if (step === "revise") {
        state.article = await writer.revise({
          messages: writeMessages(input),
          article: state.article!,
          problems: state.problems ?? [],
          ...options,
        });
        state.revised = true;
        return { next: "save", note: `"${state.article.title}"` };
      }
      const { article } = await writer.write({ ...input, ...options });
      state.article = article;
      const { report, notes } = buildArticle(article, buildOptions(state, ctx, type));
      state.problems = report.errors.length ? [...report.errors, ...notes] : [];
      return { next: state.problems.length ? "revise" : "save", note: `"${article.title}"` };
    }

    case "save":
      return await savePost(deps, run, ctx, { type, publishAt, usage, warn });

    default:
      throw new FinalError(`Unknown step "${run.step}".`);
  }
}

const buildOptions = (state: PostState, ctx: BlogContext, type: WrittenType) => ({
  candidateMap: candidatesByKey(state.photos ?? []),
  ctx,
  research: state.research ?? null,
  primaryKeyword: state.plan!.primary_keyword,
  type,
});

// ---------------------------------------------------------------------------
// Photos. No image is converted here: the platform gives a function 2 seconds of computing time.
// ---------------------------------------------------------------------------

const stockOptions = (setup: SeoSetup): StockOptions => ({
  keys: {
    pexels: setup.keys.pexels,
    unsplash: setup.keys.unsplash,
    pixabay: setup.keys.pixabay,
    unsplashAppName: setup.config.unsplashAppName,
  },
});

async function findPhotos(
  deps: Deps,
  ctx: BlogContext,
  plan: Plan,
  warn: (message: string) => void,
): Promise<PhotoGroup[]> {
  const { setup } = deps;
  // Only Unsplash lets us show its own copy; the other libraries' photos must be stored on our CDN.
  const providers = readyStockProviders(setup).ready.filter((p) => deps.upload || p === "unsplash");
  const exclude = usedPhotoKeys(ctx);
  const groups = providers.length
    ? await stockPhotoGroups(
      plan.photo_briefs,
      (query) => searchPhotos(query, { providers, perProvider: 4, exclude, ...stockOptions(setup) }),
      { onError: warn },
    )
    : [];
  if (setup.config.photoProviders.includes("catalogue")) {
    const own = await Promise.all(pickCatalogue(ctx.catalogue, plan).map(async (entry) => {
      try {
        const size = deps.imageSize((await downloadPhoto(entry.imageUrl)).bytes);
        if (!size || size.width < MIN_PHOTO_WIDTH) return null;
        return catalogueCandidate(entry, size, ctx.catalogueThumbs.get(entry.id) ?? entry.imageUrl);
      } catch (error) {
        warn(`Product photo of ${entry.name}: ${(error as Error).message}`);
        return null;
      }
    }));
    groups.push({ heading: CATALOGUE_HEADING, candidates: own.filter((c): c is PhotoCandidate => Boolean(c)) });
  }
  return groups;
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/** A candidate's small copy for the writer to look at; null leaves only its description. */
async function thumbnail(photo: PhotoCandidate): Promise<ImageBlock | null> {
  const url = photo.thumbUrl || photo.sourceUrl;
  if (!url) return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // One slow library must not use up the time the writing needs.
    const tooSlow = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), THUMB_TIMEOUT_MS)));
    const file = await Promise.race([downloadPhoto(url), tooSlow]);
    if (!file || !(file.contentType in IMAGE_TYPES) || file.bytes.byteLength > MAX_THUMB_BYTES) return null;
    return { type: "image", source: { type: "base64", media_type: file.contentType, data: toBase64(file.bytes) } };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The address a chosen photo gets in the post: Unsplash's own, else a copy in the post's folder on our CDN. */
async function storePhoto(deps: Deps, photo: PhotoCandidate, slug: string): Promise<StoredPhoto> {
  if (photo.provider === "unsplash") {
    await reportUnsplashDownload(photo, stockOptions(deps.setup)).catch((error: Error) =>
      console.warn(`[automation] Unsplash download report failed: ${error.message}`)
    );
    return { url: photo.hotlinkUrl! };
  }
  if (!deps.upload) {
    // Our own photos are on our CDN already.
    if (photo.provider === "catalogue") return { url: photo.sourceUrl! };
    throw new Error("the R2 keys are not set");
  }
  const { bytes, contentType } = await downloadPhoto(photo.sourceUrl!);
  const extension = IMAGE_TYPES[contentType];
  if (!extension) throw new Error(`${contentType} is not a format we store`);
  if (bytes.byteLength > MAX_STORED_PHOTO_BYTES) throw new Error("the file is over 6 MB");
  const id = String(photo.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const fileName = `${photo.provider}-${id}.${extension}`;
  const path = `blog-posts/generated/${slug}/${fileName}`;
  const publicUrl = await deps.upload(path, bytes, contentType);
  return { url: publicUrl, uploaded: { path, publicUrl, fileName, uploadedAt: deps.now().toISOString() } };
}

// ---------------------------------------------------------------------------
// Saving
// ---------------------------------------------------------------------------

type SavedPost = Pick<BlogPostRow, "id" | "title" | "is_published" | "published_at">;

async function savePost(
  deps: Deps,
  run: Run,
  ctx: BlogContext,
  { type, publishAt, usage, warn }: {
    type: WrittenType;
    publishAt: Date;
    usage: Usage;
    warn: (message: string) => void;
  },
): Promise<StepResult> {
  const { service } = deps;
  const state = run.state as PostState;

  // Already there after a go that saved the post but not the run.
  let post: SavedPost | undefined = ctx.posts.find((p) => p.reference?.generated?.runId === run.id);
  let failed: string[] = [];
  if (!post) {
    if (!(await stillRunning(deps, run))) return {};
    const article = state.article!;
    const options = buildOptions(state, ctx, type);
    const built = buildArticle(article, options);
    failed = built.report.errors;
    for (const note of built.notes) warn(note);
    const slug = postSlug(ctx, article);
    const stored = await storePhotos(article, built, options, (photo) => storePhoto(deps, photo, slug), warn);
    const schedule = await blogSchedule(deps);
    const row = blogPostRow({
      by: AUTOMATION,
      slug,
      type,
      plan: state.plan!,
      article,
      research: options.research,
      keywordRow: checkPlanKeyword(ctx, state.plan!, []).row,
      stored,
      errors: failed,
      revised: Boolean(state.revised),
      usage,
      model: DEFAULT_MODEL,
      publishedAt: publishAt,
      draft: Boolean(run.input?.draft) || !schedule.options.publish,
      extra: { runId: run.id },
    });
    const { data, error } = await service
      .from("blog_posts")
      .insert(row)
      .select("id, title, is_published, published_at")
      .single();
    if (error) throw new Error(`The post could not be saved: ${error.message}`);
    post = data as SavedPost;
    if (!(await stillRunning(deps, run))) {
      // Stopped in the second it was being saved: take back the post that was just added.
      await service.from("blog_posts").delete().eq("id", post.id);
      return {};
    }
    const related = relatedPostIds(ctx, article, post.id);
    if (related.length) {
      const { error: relatedError } = await service
        .from("blog_post_related")
        .insert(related.map((id, i) => ({ post_id: post!.id, related_post_id: id, sort_order: i + 1 })));
      if (relatedError) warn(`Related posts not saved: ${relatedError.message}`);
    }
  }
  if (post.is_published) await queueGoLive(deps, run, post, warn);

  const why = failed.length ? `, because it still fails ${plural(failed.length, "check")}: ${failed.join(" ")}` : "";
  return { postId: post.id, note: `"${post.title}"${post.is_published ? "" : ` saved as a draft${why}`}` };
}

/** Queues the cache clearing for the moment the post goes live, once per post. */
async function queueGoLive(deps: Deps, run: Run, post: SavedPost, warn: (message: string) => void): Promise<void> {
  const runs = () => deps.service.from("automation_runs");
  const { data: queued } = await runs().select("id").eq("kind", "blog_live").eq("post_id", post.id);
  if ((queued as Json[] | null)?.length) return;
  const at = post.published_at ?? deps.now().toISOString();
  const { error } = await runs().insert({
    kind: "blog_live",
    trigger: run.trigger,
    post_id: post.id,
    parent_id: run.id,
    publish_at: at,
    not_before: at,
    created_by: run.created_by,
  });
  if (error) warn(`The website's cache won't be cleared at publishing time: ${error.message}`);
}
