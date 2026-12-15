/**
 * When the week's posts go live and what kind each one is. All dates are Hobart dates, so a post is at
 * 9 am whether or not daylight saving is on. Runtime-neutral (Deno, Node).
 */
import { TYPES, typeAfter } from "../blog/pipeline.ts";
import type { WrittenType } from "../blog/writer.ts";
import { HOBART_TIME_ZONE, type HobartDate, hobartDate } from "../seo/season.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A batch fills the slots up to a day past the next batch, so the next one never starts late. */
const OVERLAP_MS = DAY;
/** Time to read a post before it goes live. */
export const LEAD_MS = 12 * HOUR;
export const MAX_POSTS = 10;

/** How far Hobart's clock is ahead of UTC at an instant, in ms. */
function hobartOffset(at: number): number {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: HOBART_TIME_ZONE,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  }).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const local = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return local - Math.floor(at / 1000) * 1000;
}

/** The instant when it is `time` ("09:00") on a calendar date in Hobart. */
export function hobartInstant(date: HobartDate, time: string): Date {
  const [hours, minutes] = time.split(":").map(Number);
  const local = Date.UTC(date.year, date.month - 1, date.day, hours, minutes);
  // The offset at the answer, not at the first guess, which can fall on the other side of a clock change.
  const guess = local - hobartOffset(local - 10 * HOUR);
  return new Date(local - hobartOffset(guess));
}

export function addDays(date: HobartDate, days: number): HobartDate {
  const d = new Date(Date.UTC(date.year, date.month - 1, date.day + days));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
}

/** The first instant of this month in Hobart. */
export function monthStart(now: Date): Date {
  return hobartInstant({ ...hobartDate(now), day: 1 }, "00:00");
}

/**
 * The publishing times still to fill: every `everyDays` days after the last automatic post, none
 * sooner than LEAD_MS from now, up to a day past the next batch (or `count` of them).
 */
export function publishSlots({ now, lastPublishAt, nextBatchAt, everyDays, publishTime, count }: {
  now: Date;
  /** When the latest automatic post goes, or went, live. */
  lastPublishAt: Date | null;
  /** The next scheduled batch; null when the schedule is off (a week from now is used). */
  nextBatchAt: Date | null;
  everyDays: number;
  publishTime: string;
  /** Exactly this many, however far ahead they fall. */
  count?: number;
}): Date[] {
  const earliest = now.getTime() + LEAD_MS;
  const until = (nextBatchAt && nextBatchAt > now ? nextBatchAt.getTime() : now.getTime() + 7 * DAY) + OVERLAP_MS;

  let day = lastPublishAt ? addDays(hobartDate(lastPublishAt), everyDays) : hobartDate(now);
  // Behind (the first batch, or after a pause): start at the first time that leaves room to read the post.
  if (hobartInstant(day, publishTime).getTime() < earliest) {
    day = hobartDate(now);
    while (hobartInstant(day, publishTime).getTime() < earliest) day = addDays(day, 1);
  }

  const slots: Date[] = [];
  const wanted = Math.min(count ?? MAX_POSTS, MAX_POSTS);
  while (slots.length < wanted) {
    const at = hobartInstant(day, publishTime);
    if (count === undefined && at.getTime() > until) break;
    slots.push(at);
    day = addDays(day, everyDays);
  }
  return slots;
}

/**
 * A type per slot: the enabled types in turn, starting after the last post's. The first news post is
 * moved to the first slot, so that its story is still fresh when it appears. `seoLeft` is how many
 * keyword articles can still be written this month; after those, recipes (or news) take the turn.
 */
export function slotTypes({ last, types, count, seoLeft }: {
  last: string | undefined;
  types: WrittenType[];
  count: number;
  seoLeft: number;
}): WrittenType[] {
  const enabled = TYPES.filter((t) => types.includes(t));
  const out: WrittenType[] = [];
  let previous = last;
  for (let i = 0; i < count; i++) {
    let type = typeAfter(previous, enabled);
    previous = type;
    if (type === "seo" && out.filter((t) => t === "seo").length >= seoLeft) {
      const other = enabled.filter((t) => t !== "seo");
      if (!other.length) break;
      type = other.includes("recipe") ? "recipe" : other[0];
    }
    out.push(type);
  }
  const news = out.indexOf("news");
  if (news > 0) out.unshift(...out.splice(news, 1));
  return out;
}
