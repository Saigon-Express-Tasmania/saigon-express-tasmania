/**
 * The automation's options (automation_schedules.options), as the Settings page edits them and the
 * automation Edge Function reads them. Runtime-neutral (browser, Deno, Node).
 */

export const AUTO_TYPES = ["seo", "recipe", "news"] as const;
export type AutoType = (typeof AUTO_TYPES)[number];

export type BlogOptions = {
  /** Days between two posts going live (1-14). */
  everyDays: number;
  /** When a post goes live, Hobart time ("09:00"). */
  publishTime: string;
  /** The kinds of post that take turns. */
  types: AutoType[];
  /** false = save every post as a draft for a person to publish. */
  publish: boolean;
  /** Stop starting runs once this month's have cost this much (US$). 0 = no limit. */
  monthlyBudgetUsd: number;
};

export type KeywordOptions = {
  /** New keywords to add each week, at most (1-30). */
  count: number;
};

export const DEFAULT_BLOG_OPTIONS: BlogOptions = {
  everyDays: 2,
  publishTime: "09:00",
  types: [...AUTO_TYPES],
  publish: true,
  monthlyBudgetUsd: 20,
};

export const DEFAULT_KEYWORD_OPTIONS: KeywordOptions = { count: 10 };

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

function wholeNumber(value: unknown, fallback: number, min: number, max: number): number {
  if (value === null || value === "" || typeof value === "boolean") return fallback;
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback;
}

/** "9:00" or "09:00:00" as "09:00"; the fallback for anything else. */
export function cleanTime(value: unknown, fallback: string): string {
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(String(value ?? "").trim());
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) return fallback;
  return `${m[1].padStart(2, "0")}:${m[2]}`;
}

/** A tolerant read: unknown fields are dropped, missing or wrong ones get their default. */
export function parseBlogOptions(value: unknown): BlogOptions {
  const raw = asRecord(value);
  const d = DEFAULT_BLOG_OPTIONS;
  const types = Array.isArray(raw.types) ? AUTO_TYPES.filter((t) => (raw.types as unknown[]).includes(t)) : [];
  const budget = Number(raw.monthlyBudgetUsd);
  return {
    everyDays: wholeNumber(raw.everyDays, d.everyDays, 1, 14),
    publishTime: cleanTime(raw.publishTime, d.publishTime),
    types: types.length ? types : [...d.types],
    publish: typeof raw.publish === "boolean" ? raw.publish : d.publish,
    monthlyBudgetUsd:
      raw.monthlyBudgetUsd == null || raw.monthlyBudgetUsd === "" || !Number.isFinite(budget)
        ? d.monthlyBudgetUsd
        : Math.min(Math.max(Math.round(budget * 100) / 100, 0), 500),
  };
}

export function parseKeywordOptions(value: unknown): KeywordOptions {
  return { count: wholeNumber(asRecord(value).count, DEFAULT_KEYWORD_OPTIONS.count, 1, 30) };
}
