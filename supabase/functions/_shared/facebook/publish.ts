/**
 * What publishing a public.fb_posts row means, with no I/O: the checks, the exact Graph requests,
 * the content digest and the duplicate guard. A port of fbposter's publisher.py build_plan,
 * drafts.py schedule_issue and history.py blocking. fbposter (database mode) uses the same digest
 * and guard over the same tables, so the two publishers never post the same thing twice.
 */
import { type GraphCall, postPermalink } from "./graph.ts";

export type PostType = "text" | "link" | "photo" | "photos";

export type PostImage = {
  url: string;
  path?: string | null;
  sha256?: string | null;
  width?: number | null;
  height?: number | null;
  made_by_ai?: boolean | null;
};

export type PostRow = {
  id: string;
  name: string;
  status: string;
  post_type: PostType;
  caption: string;
  link: string | null;
  images: PostImage[];
  schedule_at: string | null;
};

export type PublishEvent = {
  attempt_id: string;
  event: "attempt" | "published" | "scheduled" | "failed" | "unknown" | "deleted";
  post_id: string | null;
  post_name: string;
  digest: string | null;
  fb_post_id: string | null;
  permalink: string | null;
  at: string;
};

export const MIN_SCHEDULE_AHEAD_MS = 10 * 60 * 1000;
export const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 60 * 60 * 1000;
export const PAGE_ID_PLACEHOLDER = "{page_id}";

/** Why Meta would refuse this publish time, or null if it is acceptable. */
export function scheduleIssue(schedule: Date, now: Date): string | null {
  const ahead = schedule.getTime() - now.getTime();
  if (ahead <= 0) return `The schedule is in the past: ${schedule.toISOString()}.`;
  if (ahead < MIN_SCHEDULE_AHEAD_MS) {
    return "The schedule is too soon. Meta needs at least 10 minutes' notice. Pick a later time, or remove the schedule to post now.";
  }
  if (ahead > MAX_SCHEDULE_AHEAD_MS) {
    const latest = new Date(now.getTime() + MAX_SCHEDULE_AHEAD_MS);
    return `The schedule is too far ahead. Meta accepts up to 30 days, so the latest time right now is ${latest.toISOString()}.`;
  }
  return null;
}

/** What stops this post from being published as it is. */
export function validatePost(post: PostRow, now: Date): string[] {
  const issues: string[] = [];
  const images = post.images ?? [];
  if (!["text", "link", "photo", "photos"].includes(post.post_type)) issues.push(`Unknown post type ${post.post_type}.`);
  if (post.post_type === "text" && !post.caption.trim()) issues.push("A text post needs text.");
  if (post.post_type === "link") {
    if (!post.link || !/^https:\/\/[^\s]+$/.test(post.link)) issues.push("A link post needs a full https:// address.");
  }
  if (post.post_type === "photo" && images.length !== 1) {
    issues.push(`A photo post takes 1 image, not ${images.length}.`);
  }
  if (post.post_type === "photos" && images.length < 2) issues.push("A post with several photos needs at least 2.");
  if ((post.post_type === "text" || post.post_type === "link") && images.length) {
    issues.push(`A ${post.post_type} post has no images.`);
  }
  for (const [index, image] of images.entries()) {
    if (!image?.url || !/^https:\/\/[^\s]+$/.test(image.url)) issues.push(`Image ${index + 1} has no public https address.`);
  }
  if (post.schedule_at) {
    const issue = scheduleIssue(new Date(post.schedule_at), now);
    if (issue) issues.push(issue);
  }
  return issues;
}

function hex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The text the digest is made from. The schedule is left out: moving a post is not new content. */
export function digestInput(post: Pick<PostRow, "post_type" | "link" | "images" | "caption">): string {
  const images = (post.images ?? []).map((image) => image.sha256 || image.url).join(",");
  return `${post.post_type}\n${post.link ?? ""}\n${images}\n${post.caption}`;
}

/** sha256 of the post type, link, images and text. Shared with fbposter (core/db digest). */
export async function postDigest(post: Pick<PostRow, "post_type" | "link" | "images" | "caption">): Promise<string> {
  const bytes = new TextEncoder().encode(digestInput(post));
  return hex(await crypto.subtle.digest("SHA-256", bytes));
}

export type PublishPlan = { uploads: GraphCall[]; final: GraphCall; scheduled: boolean };

function withoutEmpty(fields: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value));
}

export function attachedMedia(mediaIds: string[]): Record<string, string> {
  return Object.fromEntries(mediaIds.map((id, index) => [`attached_media[${index}]`, JSON.stringify({ media_fbid: id })]));
}

/** The exact requests for a post. Previews and live publishing both use this. */
export function buildPlan(post: PostRow, pageId: string | null): PublishPlan {
  const page = pageId || PAGE_ID_PLACEHOLDER;
  let schedule: Record<string, string> = post.schedule_at
    ? {
      published: "false",
      scheduled_publish_time: String(Math.floor(new Date(post.schedule_at).getTime() / 1000)),
    }
    : {};
  const images = post.images ?? [];
  if (post.post_type === "photo") {
    const data = withoutEmpty({ caption: post.caption });
    return {
      uploads: [],
      final: { method: "POST", path: `${page}/photos`, data: { url: images[0]?.url ?? "", ...data, ...schedule } },
      scheduled: Boolean(post.schedule_at),
    };
  }
  let data = withoutEmpty({ message: post.caption, link: post.post_type === "link" ? post.link ?? "" : "" });
  let uploads: GraphCall[] = [];
  if (post.post_type === "photos") {
    const uploadFields: Record<string, string> = { published: "false" };
    if (post.schedule_at) {
      // Meta requires both of these for a scheduled post with several photos.
      uploadFields.temporary = "true";
      schedule = { ...schedule, unpublished_content_type: "SCHEDULED" };
    }
    uploads = images.map((image) => ({
      method: "POST" as const,
      path: `${page}/photos`,
      data: { url: image.url, ...uploadFields },
    }));
    data = { ...data, ...attachedMedia(uploads.map((_, index) => `<ID of photo ${index + 1}>`)) };
  }
  return {
    uploads,
    final: { method: "POST", path: `${page}/feed`, data: { ...data, ...schedule } },
    scheduled: Boolean(post.schedule_at),
  };
}

/** The final call with the uploaded photos' real IDs in place of the placeholders. */
export function finalWithMedia(plan: PublishPlan, mediaIds: string[]): GraphCall {
  if (!plan.uploads.length) return plan.final;
  const data = Object.fromEntries(Object.entries(plan.final.data).filter(([key]) => !key.startsWith("attached_media[")));
  return { ...plan.final, data: { ...data, ...attachedMedia(mediaIds) } };
}

export function describePlan(plan: PublishPlan, version: string) {
  return [...plan.uploads, plan.final].map((call) => ({
    method: call.method,
    url: `https://graph.facebook.com/${version}/${call.path}`,
    data: call.data,
  }));
}

/**
 * The earlier attempt that makes publishing this post risky, if there is one: the same content
 * already published or scheduled (and not deleted since), or an attempt with no clear outcome for
 * the same content or the same post. A fixed typo does not make an unclear first try safe.
 */
export function blockingEvent(events: PublishEvent[], post: Pick<PostRow, "id" | "name">, digest: string): PublishEvent | null {
  const deleted = new Set(events.filter((event) => event.event === "deleted" && event.fb_post_id).map((event) => event.fb_post_id));
  // The last event of each attempt, oldest attempt first.
  const latest = new Map<string, PublishEvent>();
  for (const event of [...events].sort((a, b) => a.at.localeCompare(b.at))) {
    if (event.event === "deleted") continue;
    latest.delete(event.attempt_id);
    latest.set(event.attempt_id, event);
  }
  const attempts = [...latest.values()];
  const samePost = (event: PublishEvent) => (event.post_id ? event.post_id === post.id : event.post_name === post.name);
  const latestForPost = [...attempts].reverse().find(samePost) ?? null;
  for (const event of [...attempts].reverse()) {
    const sameContent = event.digest === digest;
    if (event.event === "published" || event.event === "scheduled") {
      if (sameContent && !deleted.has(event.fb_post_id)) return event;
    } else if ((event.event === "attempt" || event.event === "unknown") && (sameContent || event === latestForPost)) {
      return event;
    }
  }
  return null;
}

export function duplicateMessage(event: PublishEvent): string {
  const when = new Date(event.at).toLocaleString("en-AU", { timeZone: "Australia/Hobart" });
  if (event.event === "published" || event.event === "scheduled") {
    return `The same content was already ${event.event} on ${when}: ${event.permalink ?? "see the Page"}.`;
  }
  return `An earlier try to publish ${event.post_name || "this post"} on ${when} had no clear result, so it may already be on ` +
    "the Page. Look at the Page's posts and scheduled posts first. If it is not there, publish again with " +
    "\"I checked the Page\" ticked.";
}

export function permalinkFor(postId: string): string {
  return postPermalink(postId);
}
