/**
 * facebook-page: the admin dashboard's link to the Facebook Page.
 *
 * Holds the Page token and App Secret (public.fb_settings, service role only) and is the only
 * place in the admin that publishes. The AI assistant cannot call it: a person clicks Publish.
 * A port of fbposter's auth.py, graph.py and publisher.py (see _shared/facebook/). fbposter, in
 * database mode, publishes with the same claim, digest and duplicate guard over the same tables.
 *
 * POST { action: "status" }                                   → Page, token state, Graph version
 * POST { action: "connect", appId?, appSecret?, userToken, pageId? }
 * POST { action: "disconnect", forgetApp? }
 * POST { action: "set-version", version }                     → version null: the default
 * POST { action: "sitemap" }                                  → the site's English page paths
 * POST { action: "preview", postId }                          → the exact requests, issues, digest
 * POST { action: "publish", postId, digest, scheduleAt, allowDuplicate? }
 * POST { action: "posts", limit? }                            → recent and scheduled Page posts
 * POST { action: "delete", fbPostId }
 * POST { action: "sync-archive", full? }                      → old posts saved, photos with no seed
 * POST { action: "photo", photoId }                           → one Page photo, base64
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { requireAdmin } from "../_shared/auth.ts";
import { handleCors, jsonResponse } from "../_shared/cors.ts";
import { createServiceClient } from "../_shared/supabase.ts";
import { toBase64 } from "../_shared/ai/gemini-image.ts";
import { GraphClient, GraphError, MetaApp, pickPage, postPermalink, requirePostId } from "../_shared/facebook/graph.ts";
import {
  blockingEvent,
  buildPlan,
  describePlan,
  duplicateMessage,
  finalWithMedia,
  type PostRow,
  postDigest,
  type PublishEvent,
  scheduleIssue,
  validatePost,
} from "../_shared/facebook/publish.ts";
import { isGraphVersion, loadFbSettings, saveFbSettings, secretHint, type FbSettings } from "../_shared/facebook/settings.ts";
import { isSitemapIndex, MAX_SITEMAP_BYTES, sitemapLocations, sitemapPaths, siteHosts, siteOrigin } from "../_shared/facebook/site.ts";

const MAX_BODY_BYTES = 64 * 1024;
const MAX_PHOTO_BYTES = 15 * 1024 * 1024;
const ARCHIVE_MONTHS = 24;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

class RequestError extends Error {
  constructor(message: string, readonly status = 400, readonly extra: Record<string, unknown> = {}) {
    super(message);
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestError("Invalid request body");
  return value as Record<string, unknown>;
}

function text(value: unknown, name: string, pattern?: RegExp): string {
  if (typeof value !== "string" || !value.trim()) throw new RequestError(`${name} is missing.`);
  const trimmed = value.trim();
  if (pattern && !pattern.test(trimmed)) throw new RequestError(`${name} does not look right.`);
  return trimmed;
}

function optionalText(value: unknown, name: string, pattern?: RegExp): string | null {
  if (value === undefined || value === null || value === "") return null;
  return text(value, name, pattern);
}

const NOT_CONNECTED = "Connect the Facebook Page first, under Settings → Facebook Page.";

function pageClient(settings: FbSettings): { client: GraphClient; pageId: string } {
  if (!settings.connected) throw new RequestError(NOT_CONNECTED, 409);
  const client = new GraphClient(settings.get("page_token"), settings.version, [settings.get("app_secret")]);
  return { client, pageId: settings.get("page_id") };
}

// ---------------------------------------------------------------------------
// status / connect / disconnect / set-version
// ---------------------------------------------------------------------------

async function status(service: SupabaseClient) {
  const settings = await loadFbSettings(service);
  const appId = settings.get("app_id");
  const appSecret = settings.get("app_secret");
  let token = null;
  let tokenError: string | null = null;
  if (settings.connected) {
    try {
      token = appId && appSecret
        ? await new MetaApp(appId, appSecret, settings.version).inspect(settings.get("page_token"))
        : await new GraphClient(settings.get("page_token"), settings.version).tokenInfo();
    } catch (err) {
      tokenError = err instanceof Error ? err.message : "The token could not be checked.";
    }
  }
  return {
    connected: settings.connected,
    page: settings.connected ? { id: settings.get("page_id"), name: settings.get("page_name") } : null,
    appId: appId || null,
    appSecretHint: secretHint(appSecret),
    graphVersion: settings.version,
    graphVersionSaved: Boolean(settings.get("graph_api_version")),
    token,
    tokenError,
    connectedAt: settings.updatedAt("page_token"),
  };
}

async function connect(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const settings = await loadFbSettings(service);
  const appId = optionalText(body.appId, "The App ID", /^[0-9]{5,25}$/) ?? settings.get("app_id");
  const appSecret = optionalText(body.appSecret, "The App Secret", /^[0-9A-Za-z]{16,64}$/) ?? settings.get("app_secret");
  if (!appId || !appSecret) {
    throw new RequestError("Fill in the App ID and App Secret from your Meta app's dashboard, under App settings → Basic.");
  }
  const userToken = text(body.userToken, "The access token", /^[^\s]{20,2000}$/);
  const pageId = optionalText(body.pageId, "The Page ID", /^[0-9]{5,25}$/);

  const pages = await new MetaApp(appId, appSecret, settings.version).pages(userToken);
  if (!pageId && pages.length > 1) {
    // Nothing is saved yet: the admin picks a Page and sends the same token again.
    return { choose: pages.map((page) => ({ id: page.id, name: page.name, canPost: page.canPost })) };
  }
  const page = pickPage(pages, pageId ?? "");
  if (!page.canPost) {
    throw new RequestError(
      `Your role on ${page.name} does not let you post. Ask for full control, or a role with the "Create content" task, then try again.`,
    );
  }
  await saveFbSettings(service, userId, {
    app_id: appId,
    app_secret: appSecret,
    page_id: page.id,
    page_name: page.name,
    page_token: page.token,
  });
  return await status(service);
}

async function disconnect(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const clear: Parameters<typeof saveFbSettings>[2] = { page_id: null, page_name: null, page_token: null };
  if (body.forgetApp === true) Object.assign(clear, { app_id: null, app_secret: null });
  await saveFbSettings(service, userId, clear);
  return await status(service);
}

async function setVersion(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  if (body.version !== null && !isGraphVersion(body.version)) {
    throw new RequestError("A Graph API version looks like v26.0.");
  }
  await saveFbSettings(service, userId, { graph_api_version: body.version as string | null });
  return await status(service);
}

// ---------------------------------------------------------------------------
// sitemap
// ---------------------------------------------------------------------------

async function download(url: string, kinds: string[], limit: number): Promise<{ bytes: Uint8Array; kind: string } | null> {
  let response: Response;
  try {
    // No credentials of any kind go with this request.
    response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(30_000) });
  } catch {
    return null;
  }
  const kind = response.headers.get("content-type") ?? "";
  if (response.status !== 200 || !kinds.some((wanted) => kind.startsWith(wanted)) || !response.body) {
    await response.body?.cancel();
    return null;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > limit) return null;
    chunks.push(chunk);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }
  return { bytes, kind };
}

async function sitemap(service: SupabaseClient) {
  const { data, error } = await service.from("settings").select("value").eq("key", "site_url").maybeSingle();
  if (error) throw new Error(`Failed to read the site address: ${error.message}`);
  const site = siteOrigin(data?.value as string | undefined);
  if (!site) throw new RequestError("The site address (site_url) is not set in Settings, so links cannot be checked.");

  const kinds = ["application/xml", "text/xml"];
  const first = await download(`${site}/sitemap.xml`, kinds, MAX_SITEMAP_BYTES);
  if (!first) throw new RequestError(`Could not read ${site}/sitemap.xml, so links to pages are not checked.`, 502);
  let xml = new TextDecoder().decode(first.bytes);
  if (isSitemapIndex(xml)) {
    // One level of child sitemaps, on our own hosts only.
    const hosts = siteHosts(site);
    const children = sitemapLocations(xml)
      .filter((address) => {
        try {
          const url = new URL(address);
          return url.protocol === "https:" && hosts.has(url.hostname.toLowerCase());
        } catch {
          return false;
        }
      })
      .slice(0, 10);
    const parts = await Promise.all(children.map((child) => download(child, kinds, MAX_SITEMAP_BYTES)));
    xml = parts.filter(Boolean).map((part) => new TextDecoder().decode(part!.bytes)).join("\n");
  }
  const paths = sitemapPaths(xml, site);
  if (!paths.length) throw new RequestError(`${site}/sitemap.xml lists no pages, so links to pages are not checked.`, 502);
  return { site, paths };
}

// ---------------------------------------------------------------------------
// preview / publish
// ---------------------------------------------------------------------------

type PostRecord = PostRow & { updated_at: string };

async function loadPost(service: SupabaseClient, postId: string): Promise<PostRecord> {
  const { data, error } = await service
    .from("fb_posts")
    .select("id, name, status, post_type, caption, link, images, schedule_at, updated_at")
    .eq("id", postId)
    .maybeSingle();
  if (error) throw new Error(`Failed to load the post: ${error.message}`);
  if (!data) throw new RequestError("That post no longer exists.", 404);
  return data as PostRecord;
}

async function loadEvents(service: SupabaseClient): Promise<PublishEvent[]> {
  const { data, error } = await service
    .from("fb_publish_events")
    .select("attempt_id, event, post_id, post_name, digest, fb_post_id, permalink, at")
    .order("at", { ascending: true })
    .limit(10_000);
  if (error) throw new Error(`Failed to load the publishing history: ${error.message}`);
  return (data ?? []) as PublishEvent[];
}

function sameInstant(a: string | null, b: string | null): boolean {
  if (!a || !b) return !a && !b;
  return new Date(a).getTime() === new Date(b).getTime();
}

async function preview(service: SupabaseClient, body: Record<string, unknown>) {
  const postId = text(body.postId, "postId", UUID_RE);
  const settings = await loadFbSettings(service);
  const post = await loadPost(service, postId);
  const now = new Date();
  const plan = buildPlan(post, settings.connected ? settings.get("page_id") : null);
  const digest = await postDigest(post);
  const blocking = blockingEvent(await loadEvents(service), post, digest);
  return {
    post: { id: post.id, name: post.name, status: post.status, scheduleAt: post.schedule_at },
    page: settings.connected ? { id: settings.get("page_id"), name: settings.get("page_name") } : null,
    graphVersion: settings.version,
    issues: validatePost(post, now),
    requests: describePlan(plan, settings.version),
    scheduled: plan.scheduled,
    digest,
    duplicate: blocking ? duplicateMessage(blocking) : null,
  };
}

async function publish(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const postId = text(body.postId, "postId", UUID_RE);
  const reviewedDigest = text(body.digest, "digest", /^[0-9a-f]{64}$/);
  const reviewedSchedule = optionalText(body.scheduleAt, "scheduleAt");
  const allowDuplicate = body.allowDuplicate === true;

  const settings = await loadFbSettings(service);
  const { client, pageId } = pageClient(settings);
  const post = await loadPost(service, postId);
  const claimable = allowDuplicate ? ["draft", "failed", "unknown"] : ["draft", "failed"];
  if (!claimable.includes(post.status)) {
    const why = post.status === "unknown"
      ? "Its last try had no clear result. Check the Page first, then tick \"I checked the Page\"."
      : `It is ${post.status}.`;
    throw new RequestError(`This post cannot be published. ${why}`, 409);
  }
  const issues = validatePost(post, new Date());
  if (issues.length) throw new RequestError(issues.join(" "), 400, { issues });
  const digest = await postDigest(post);
  if (digest !== reviewedDigest || !sameInstant(post.schedule_at, reviewedSchedule)) {
    throw new RequestError(`${post.name} changed after you reviewed it. Look at it again, then publish.`, 409);
  }
  if (!allowDuplicate) {
    const blocking = blockingEvent(await loadEvents(service), post, digest);
    if (blocking) throw new RequestError(duplicateMessage(blocking), 409, { duplicate: true });
  }

  // The claim: only one publisher wins, and only if nobody changed the post since it was read.
  const { data: claimed, error: claimError } = await service
    .from("fb_posts")
    .update({ status: "publishing" })
    .eq("id", post.id)
    .in("status", claimable)
    .eq("updated_at", post.updated_at)
    .select("id")
    .maybeSingle();
  if (claimError) throw new Error(`Failed to claim the post: ${claimError.message}`);
  if (!claimed) throw new RequestError(`${post.name} changed or is being published by someone else. Reload and look again.`, 409);

  const attemptId = crypto.randomUUID();
  const log = async (event: PublishEvent["event"], extra: Record<string, string | null> = {}) => {
    const { error } = await service.from("fb_publish_events").insert({
      post_id: post.id,
      post_name: post.name,
      attempt_id: attemptId,
      event,
      post_type: post.post_type,
      digest,
      schedule_at: post.schedule_at,
      origin: "admin",
      user_id: userId,
      ...extra,
    });
    if (error) throw new Error(`Failed to log the ${event} event: ${error.message}`);
  };
  const setRow = async (values: Record<string, unknown>) => {
    const { error } = await service.from("fb_posts").update(values).eq("id", post.id);
    if (error) throw new Error(`Failed to update the post: ${error.message}`);
  };

  try {
    await log("attempt");
  } catch (err) {
    // Nothing was sent: the post goes back to how it was.
    await setRow({ status: post.status }).catch((revertError) => console.error("[facebook-page]", revertError));
    throw err;
  }

  const plan = buildPlan(post, pageId);
  let sent = false;
  let fbPostId: string | null = null;
  let createdId: string | null = null;
  try {
    const mediaIds: string[] = [];
    for (const [index, call] of plan.uploads.entries()) {
      try {
        const id = (await client.execute(call)).id;
        if (typeof id !== "string" || !id) throw new GraphError("Facebook returned no ID for the photo.", "unknown");
        mediaIds.push(id);
      } catch (err) {
        if (!(err instanceof GraphError)) throw err;
        const done = mediaIds.length ? ` Photos already uploaded: ${mediaIds.join(", ")}.` : "";
        // Unclear for the photo, but certain for the post: it was never sent.
        throw new GraphError(
          `Photo ${index + 1} of ${plan.uploads.length} failed, so nothing was posted. ${err.message}${done}`,
          "graph",
          err.details,
        );
      }
    }
    if (post.schedule_at) {
      // Uploads take time, so a schedule that was fine before may now be too soon.
      const issue = scheduleIssue(new Date(post.schedule_at), new Date());
      if (issue) throw new GraphError(issue, "graph");
    }
    sent = true;
    const answer = await client.execute(finalWithMedia(plan, mediaIds));
    // A scheduled photo may come back without post_id. Its `id` is then a photo, not a post.
    const asText = (value: unknown) => (typeof value === "string" && value ? value : null);
    fbPostId = asText(answer.post_id) ?? (post.post_type === "photo" ? null : asText(answer.id));
    createdId = fbPostId ?? asText(answer.id);
    if (!createdId) throw new GraphError("Facebook accepted the request but returned no ID.", "unknown");
  } catch (err) {
    const unknown = sent && (!(err instanceof GraphError) || err.kind !== "graph");
    const message = err instanceof Error ? err.message : "Unknown error";
    const outcome = unknown ? "unknown" : "failed";
    const shown = unknown
      ? `${message} The post may or may not be on the Page. Look at the Page's posts and scheduled posts before you try again.`
      : message;
    try {
      await log(outcome, { error: shown.slice(0, 2000) });
    } catch (logError) {
      console.error("[facebook-page] Could not log the outcome:", logError);
    }
    await setRow({ status: outcome }).catch((rowError) => console.error("[facebook-page] Could not save the outcome:", rowError));
    if (!(err instanceof GraphError)) console.error("[facebook-page] Publish failed:", err);
    return { outcome, error: shown, postId: post.id };
  }

  // The post exists from here on. Local problems become warnings, never a failure that could make
  // someone try again.
  const outcome = plan.scheduled ? "scheduled" : "published";
  const permalink = fbPostId ? postPermalink(fbPostId) : null;
  const warnings: string[] = [];
  if (!fbPostId) {
    warnings.push(`Facebook returned only a photo ID (${createdId}). The post's own ID shows under On the Page → Scheduled.`);
  }
  try {
    await log(outcome, { fb_post_id: fbPostId, permalink });
  } catch (err) {
    warnings.push(`Posted, but the publishing history could not be updated: ${(err as Error).message}`);
  }
  try {
    await setRow({
      status: outcome,
      fb_post_id: fbPostId,
      permalink,
      published_at: outcome === "published" ? new Date().toISOString() : null,
      published_caption: post.caption,
    });
  } catch (err) {
    warnings.push(`Posted, but the post's row could not be updated: ${(err as Error).message}`);
  }
  return { outcome, postId: post.id, fbPostId, permalink, warnings };
}

// ---------------------------------------------------------------------------
// posts / delete
// ---------------------------------------------------------------------------

async function posts(service: SupabaseClient, body: Record<string, unknown>) {
  const settings = await loadFbSettings(service);
  const { client, pageId } = pageClient(settings);
  const limit = Math.min(Math.max(Number(body.limit) || 25, 1), 100);
  const [published, scheduled] = await Promise.all([
    client.posts(pageId, { limit }),
    client.posts(pageId, { scheduled: true, limit: 100 }),
  ]);

  // A scheduled row whose time has passed and that Facebook no longer lists as scheduled went out.
  const stillScheduled = new Set(scheduled.map((post) => post.id));
  const { data: rows } = await service
    .from("fb_posts")
    .select("id, fb_post_id, schedule_at")
    .eq("status", "scheduled")
    .lt("schedule_at", new Date().toISOString());
  for (const row of rows ?? []) {
    if (row.fb_post_id && !stillScheduled.has(row.fb_post_id as string)) {
      await service.from("fb_posts").update({ status: "published", published_at: row.schedule_at }).eq("id", row.id);
    }
  }
  return { page: { id: pageId, name: settings.get("page_name") }, published, scheduled };
}

async function deletePost(service: SupabaseClient, userId: string, body: Record<string, unknown>) {
  const fbPostId = text(body.fbPostId, "fbPostId");
  requirePostId(fbPostId);
  const settings = await loadFbSettings(service);
  const { client } = pageClient(settings);
  await client.delete(fbPostId);

  const warnings: string[] = [];
  const { data: row } = await service.from("fb_posts").select("id, name").eq("fb_post_id", fbPostId).maybeSingle();
  const { error: logError } = await service.from("fb_publish_events").insert({
    post_id: row?.id ?? null,
    post_name: (row?.name as string | undefined) ?? "",
    attempt_id: crypto.randomUUID(),
    event: "deleted",
    fb_post_id: fbPostId,
    origin: "admin",
    user_id: userId,
  });
  if (logError) warnings.push(`Deleted, but the publishing history could not be updated: ${logError.message}`);
  if (row) {
    const { error } = await service.from("fb_posts").update({ status: "deleted" }).eq("id", row.id);
    if (error) warnings.push(`Deleted, but the post's row could not be updated: ${error.message}`);
  }
  await service.from("fb_archive_posts").delete().eq("id", fbPostId);
  return { deleted: fbPostId, warnings };
}

// ---------------------------------------------------------------------------
// sync-archive / photo
// ---------------------------------------------------------------------------

async function syncArchive(service: SupabaseClient, body: Record<string, unknown>) {
  const settings = await loadFbSettings(service);
  const { client, pageId } = pageClient(settings);

  const oldest = new Date();
  oldest.setMonth(oldest.getMonth() - ARCHIVE_MONTHS);
  let since = oldest;
  if (body.full !== true) {
    const { data: newest } = await service
      .from("fb_archive_posts")
      .select("created_time")
      .order("created_time", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    if (newest?.created_time) {
      // A week of overlap refreshes the reactions on the last posts too.
      const from = new Date(new Date(newest.created_time as string).getTime() - 7 * 24 * 60 * 60 * 1000);
      if (from > since) since = from;
    }
  }

  const found = await client.oldPosts(pageId, { since });
  const { data: known } = await service.from("fb_archive_posts").select("id").in("id", found.map((item) => item.post.id));
  const knownIds = new Set((known ?? []).map((row) => row.id as string));
  const now = new Date().toISOString();
  for (let start = 0; start < found.length; start += 200) {
    const rows = found.slice(start, start + 200).map(({ post }) => ({ ...post, fetched_at: now }));
    const { error } = await service.from("fb_archive_posts").upsert(rows, { onConflict: "id" });
    if (error) throw new Error(`Failed to save the Page's posts: ${error.message}`);
  }

  // Photos that have no seed picture yet, leaving out the posts the generators made themselves.
  const { data: seeds, error: seedError } = await service.from("fb_seed_pictures").select("photo_ids");
  if (seedError) throw new Error(`Failed to read the seed pictures: ${seedError.message}`);
  const seeded = new Set((seeds ?? []).flatMap((row) => (row.photo_ids as string[] | null) ?? []));
  const { data: ours } = await service.from("fb_posts").select("fb_post_id").not("fb_post_id", "is", null);
  const ownPosts = new Set((ours ?? []).map((row) => row.fb_post_id as string));
  const photos = found
    .filter(({ post }) => !ownPosts.has(post.id))
    .flatMap(({ post }) =>
      post.photos
        .filter((photoId) => !seeded.has(photoId))
        .map((photoId) => ({ photoId, postId: post.id, createdTime: post.created_time, reactions: post.reactions }))
    );
  return {
    since: since.toISOString(),
    fetched: found.length,
    added: found.filter(({ post }) => !knownIds.has(post.id)).length,
    photos,
  };
}

function isFacebookCdn(address: string): boolean {
  try {
    const url = new URL(address);
    const host = url.hostname.toLowerCase();
    return url.protocol === "https:" && (host === "fbcdn.net" || host.endsWith(".fbcdn.net"));
  } catch {
    return false;
  }
}

async function photo(service: SupabaseClient, body: Record<string, unknown>) {
  const photoId = text(body.photoId, "photoId", /^[0-9]{5,25}$/);
  const settings = await loadFbSettings(service);
  const { client } = pageClient(settings);
  const source = await client.photoSource(photoId);
  if (!source) throw new RequestError(`Facebook has no picture for photo ${photoId}.`, 404);
  if (!isFacebookCdn(source)) throw new RequestError(`Photo ${photoId} is not on Facebook's own servers.`, 502);
  const file = await download(source, ["image/"], MAX_PHOTO_BYTES);
  if (!file) throw new RequestError(`Could not download photo ${photoId}.`, 502);
  return { photoId, contentType: file.kind.split(";")[0], data: toBase64(file.bytes) };
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;
  if (req.method !== "POST") return jsonResponse({ error: "Method not allowed" }, 405);

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  try {
    const length = Number(req.headers.get("content-length") ?? 0);
    if (length > MAX_BODY_BYTES) throw new RequestError("Request too large.", 413);
    let raw: unknown;
    try {
      raw = await req.json();
    } catch {
      throw new RequestError("Invalid JSON body");
    }
    const body = asRecord(raw);
    const service = createServiceClient();

    switch (body.action) {
      case "status":
        return jsonResponse(await status(service));
      case "connect":
        return jsonResponse(await connect(service, auth.userId, body));
      case "disconnect":
        return jsonResponse(await disconnect(service, auth.userId, body));
      case "set-version":
        return jsonResponse(await setVersion(service, auth.userId, body));
      case "sitemap":
        return jsonResponse(await sitemap(service));
      case "preview":
        return jsonResponse(await preview(service, body));
      case "publish":
        return jsonResponse(await publish(service, auth.userId, body));
      case "posts":
        return jsonResponse(await posts(service, body));
      case "delete":
        return jsonResponse(await deletePost(service, auth.userId, body));
      case "sync-archive":
        return jsonResponse(await syncArchive(service, body));
      case "photo":
        return jsonResponse(await photo(service, body));
      default:
        throw new RequestError("Unknown action");
    }
  } catch (err) {
    if (err instanceof RequestError) return jsonResponse({ error: err.message, ...err.extra }, err.status);
    if (err instanceof GraphError) {
      return jsonResponse({ error: err.message, kind: err.kind, code: err.code }, err.kind === "network" ? 503 : 502);
    }
    console.error(`[facebook-page] Error (admin ${auth.userId}):`, err);
    return jsonResponse({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});
