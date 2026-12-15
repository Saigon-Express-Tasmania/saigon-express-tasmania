/**
 * SEO keyword helpers shared by the admin AI assistant (browser), the admin-seo Edge Function
 * (Deno) and the command-line tools (Node, which strips the types itself).
 *
 * Keep this module runtime-neutral: no imports from npm, Deno or Node, erasable TypeScript only.
 */

export const PRIORITIES = ["P1", "P2", "P3"] as const;
export type Priority = (typeof PRIORITIES)[number];
export const KEYWORD_STATUSES = ["active", "paused", "retired"] as const;
export type KeywordStatus = (typeof KEYWORD_STATUSES)[number];
export const KEYWORD_SOURCES = ["csv", "manual", "discover", "planner", "ads", "trend", "assistant"] as const;
export type KeywordSource = (typeof KEYWORD_SOURCES)[number];

/** The keyword category of recipe topics ("<dish> recipe"). */
export const RECIPE_CATEGORY = "Recipes";
/** The target page of blog topics. */
export const BLOG_TARGET_PAGE = "/news";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const PRIORITY_RANK: Record<string, number> = { P1: 0, P2: 1, P3: 2 };

/** One row of public.seo_keywords. */
export type KeywordRow = {
  id: number;
  keyword: string;
  normalized: string;
  language: string;
  keyword_group: string;
  category: string;
  priority: string;
  target_page: string;
  notes: string;
  season_start: number | null;
  season_end: number | null;
  needs_research: boolean;
  status: string;
  source: string;
  avg_monthly_searches: number | null;
  competition: string | null;
  cpc_low_aud: number | null;
  cpc_high_aud: number | null;
  monthly_searches: Array<{ month: string; searches: number }> | null;
  volume_updated: string | null;
};

/** Lowercase, accents removed ("Thịt kho" = "thit kho"), single spaces. */
export function normalizeKeyword(keyword: unknown): string {
  return String(keyword ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export type Season = { start: number; end: number };

/**
 * Blog topics carry two conventions in their notes:
 *   "season Nov-Dec" (or "season Jan") -> only written in those months, first in line then;
 *   "research"                         -> the post needs a web search for current facts.
 * Months are 1-12. A range may wrap past December ("season Dec-Feb").
 */
export function parseSeason(notes: unknown): Season | null {
  const m = String(notes ?? "").match(/\bseason\s+([a-z]{3})[a-z]*(?:\s*[-–]\s*([a-z]{3})[a-z]*)?/i);
  if (!m) return null;
  const start = MONTHS.indexOf(m[1].toLowerCase()) + 1;
  const end = m[2] ? MONTHS.indexOf(m[2].toLowerCase()) + 1 : start;
  if (start < 1 || end < 1) return null;
  return { start, end };
}

export function needsResearch(notes: unknown): boolean {
  return /\bresearch\b/i.test(String(notes ?? ""));
}

export function seasonLabel(season: Season | null): string {
  if (!season) return "";
  const name = (m: number) => MONTHS[m - 1].replace(/^./, (c) => c.toUpperCase());
  return season.start === season.end ? name(season.start) : `${name(season.start)}-${name(season.end)}`;
}

/** null when the keyword has no season; otherwise whether month (1-12) is inside it. */
export function inSeason(season: Season | null, month: number): boolean | null {
  if (!season) return null;
  return season.start <= season.end
    ? month >= season.start && month <= season.end
    : month >= season.start || month <= season.end;
}

export function rowSeason(row: Pick<KeywordRow, "season_start" | "season_end">): Season | null {
  return row.season_start && row.season_end ? { start: row.season_start, end: row.season_end } : null;
}

/** "what is pho", "how much catering for 50 people": the post must answer it and end with FAQs. */
export function isQuestionKeyword(keyword: string): boolean {
  return /^(what|how|why|where|when|which|who|is|are|can|do|does|should)\b/i.test(normalizeKeyword(keyword));
}

export type BlogCandidate = KeywordRow & { inSeason: boolean | null; season: Season | null };

/**
 * Unused, active blog keywords (target page /news, English) for a post type: "seo" takes every
 * category except Recipes, "recipe" only Recipes, "any" both. Out-of-season ones are left out unless
 * includeOutOfSeason. Order: in season first, then priority, then search volume, then the curated
 * order (id).
 */
export function rankBlogCandidates(
  rows: KeywordRow[],
  options: { kind: "seo" | "recipe" | "any"; month: number; used: Set<string>; includeOutOfSeason?: boolean },
): BlogCandidate[] {
  return rows
    .filter(
      (r) =>
        r.language === "en" &&
        r.target_page === BLOG_TARGET_PAGE &&
        r.status === "active" &&
        !options.used.has(r.normalized || normalizeKeyword(r.keyword)) &&
        (options.kind === "any" ||
          (options.kind === "recipe" ? r.category === RECIPE_CATEGORY : r.category !== RECIPE_CATEGORY)),
    )
    .map((r) => {
      const season = rowSeason(r);
      return { ...r, season, inSeason: inSeason(season, options.month) };
    })
    .filter((r) => options.includeOutOfSeason || r.inSeason !== false)
    .sort(
      (a, b) =>
        Number(b.inSeason === true) - Number(a.inSeason === true) ||
        (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9) ||
        (b.avg_monthly_searches ?? -1) - (a.avg_monthly_searches ?? -1) ||
        a.id - b.id,
    );
}

/** One line per candidate for a prompt: "keyword | P2 | Seasonal | IN SEASON NOW | notes". */
export function candidateLine(c: BlogCandidate): string {
  const parts = [c.keyword, c.priority, c.category];
  if (c.inSeason) parts.push("IN SEASON NOW");
  if (c.avg_monthly_searches != null) parts.push(`${c.avg_monthly_searches}/month`);
  if (c.notes) parts.push(c.notes);
  return parts.join(" | ");
}

// ---------------------------------------------------------------------------
// Overlap (keyword cannibalisation)
// ---------------------------------------------------------------------------

// Words that say what kind of page a search wants (the intent), or nothing at all, rather than what
// it is about: "pho recipe" and "how to make pho" are both about pho, and both want a recipe.
const STOP_WORDS = new Set([
  "a", "an", "and", "the", "of", "for", "to", "in", "on", "at", "with", "near", "me", "my", "your", "our",
  "is", "are", "what", "how", "why", "where", "when", "which", "who", "do", "does", "can", "should",
  "make", "making", "made", "cook", "cooking", "recipe", "recipes", "easy", "best", "guide", "ideas",
  "vietnamese", "hobart", "tasmania", "tas", "australia", "home", "homemade", "simple", "traditional",
]);

/** Meaningful words of a keyword or title, accents removed, simple plurals folded. */
export function keywordTokens(text: string): string[] {
  return [
    ...new Set(
      normalizeKeyword(text)
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w && !STOP_WORDS.has(w))
        .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)),
    ),
  ];
}

export type SearchIntent = "recipe" | "local" | "question" | "topic";

/** What kind of page a search wants: a recipe, a local place, an answer, or a general article. */
export function searchIntent(keyword: string): SearchIntent {
  const k = normalizeKeyword(keyword);
  if (/\b(recipes?|how to (make|cook)|homemade|make at home|cook at home)\b/.test(k)) return "recipe";
  if (/\b(near me|hobart|tasmania|tas|sandy bay|kingston|sorell|glebe|moonah|north hobart|takeaway|delivery|open now)\b/.test(k)) {
    return "local";
  }
  if (isQuestionKeyword(k)) return "question";
  return "topic";
}

/**
 * How much two keywords are about the same thing, 0-1: shared meaningful words over all of them
 * (Jaccard). "pho recipe" vs "how to make pho" = 1; "pho" vs "bun cha" = 0.
 */
export function keywordOverlap(a: string, b: string): number {
  const ta = new Set(keywordTokens(a));
  const tb = new Set(keywordTokens(b));
  if (!ta.size || !tb.size) return 0;
  let shared = 0;
  for (const w of ta) if (tb.has(w)) shared++;
  return shared / (ta.size + tb.size - shared);
}

/**
 * Whether two pages would compete for the same search: the same keyword, or keywords about the
 * same thing (overlap of at least 0.6) that want the same kind of page.
 */
export function keywordsCompete(a: string, b: string): boolean {
  if (!a.trim() || !b.trim()) return false;
  if (normalizeKeyword(a) === normalizeKeyword(b)) return true;
  return keywordOverlap(a, b) >= 0.6 && searchIntent(a) === searchIntent(b);
}

/**
 * keywordsCompete against a whole list, for checking many phrases at once: returns the first keyword
 * of the list that competes with a phrase, or null. Only keywords sharing a word are compared.
 */
export function competitorFinder(keywords: Iterable<string>): (phrase: string) => string | null {
  const exact = new Map<string, string>();
  const byToken = new Map<string, Array<{ keyword: string; tokens: string[]; intent: SearchIntent }>>();
  for (const keyword of keywords) {
    const normalized = normalizeKeyword(keyword);
    if (!normalized || exact.has(normalized)) continue;
    exact.set(normalized, keyword);
    const entry = { keyword, tokens: keywordTokens(keyword), intent: searchIntent(keyword) };
    for (const token of entry.tokens) byToken.set(token, [...(byToken.get(token) ?? []), entry]);
  }
  return (phrase) => {
    const same = exact.get(normalizeKeyword(phrase));
    if (same) return same;
    const tokens = new Set(keywordTokens(phrase));
    const intent = searchIntent(phrase);
    for (const token of tokens) {
      for (const entry of byToken.get(token) ?? []) {
        if (entry.intent !== intent) continue;
        const shared = entry.tokens.filter((t) => tokens.has(t)).length;
        if (shared / (tokens.size + entry.tokens.length - shared) >= 0.6) return entry.keyword;
      }
    }
    return null;
  };
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

/** One trending term (refs/seo-trends/latest.json items, public.seo_trend_items). */
export type TrendItem = {
  term: string;
  source: string;
  region: string | null;
  volume: number | null;
  period: string | null;
  growth: number | null;
  growth_year: number | null;
  url: string | null;
  note: string | null;
  date: string | null;
};

/**
 * Our own search phrases that seed the trend sources: English P1 dish, cuisine and catering keywords
 * (no accents: the suggestion services and Google Ads want what people type), one from each
 * category in turn so the first 20 cover every category.
 */
export function trendSeeds(
  rows: Array<Pick<KeywordRow, "keyword" | "language" | "priority" | "keyword_group" | "category" | "status">>,
): string[] {
  const categories = new Map<string, string[]>();
  for (const r of rows) {
    if (r.priority !== "P1" || r.language !== "en" || r.status !== "active") continue;
    if (!["dish", "cuisine", "catering"].includes(r.keyword_group)) continue;
    // deno-lint-ignore no-control-regex
    if (/[^\x00-\x7F]/.test(r.keyword)) continue;
    const key = `${r.keyword_group}/${r.category}`;
    if (!categories.has(key)) categories.set(key, []);
    categories.get(key)!.push(r.keyword);
  }
  const lists = [...categories.values()];
  const longest = Math.max(0, ...lists.map((list) => list.length));
  return Array.from({ length: longest }, (_, i) => lists.map((list) => list[i]).filter(Boolean)).flat();
}

/**
 * What is worth a model's attention (same rules as fbposter's trim_trends): Wikipedia's list of the
 * pages most read in Australia is mostly news, deaths and sport, so it is dropped; Google and Bing
 * suggest many of the same searches, so repeats go; the measured ones come first, by growth.
 */
export function trimTrends(items: TrendItem[], perSource = 25): TrendItem[] {
  const kept: TrendItem[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.source === "wikipedia" && item.region === "AU") continue;
    const key = item.term.toLowerCase().split(/\s+/).join(" ");
    if (item.source.endsWith("_suggest")) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    kept.push(item);
  }
  const bySource = new Map<string, TrendItem[]>();
  for (const item of kept) {
    const list = bySource.get(item.source) ?? [];
    list.push(item);
    bySource.set(item.source, list);
  }
  const result: TrendItem[] = [];
  for (const group of bySource.values()) {
    const ranked = group
      .map((item, index) => ({ item, index }))
      .sort(
        (a, b) =>
          Number(a.item.growth == null && a.item.volume == null) - Number(b.item.growth == null && b.item.volume == null) ||
          (b.item.growth ?? 0) - (a.item.growth ?? 0) ||
          (b.item.volume ?? 0) - (a.item.volume ?? 0) ||
          a.index - b.index,
      );
    result.push(...ranked.slice(0, perSource).map((r) => r.item));
  }
  return result;
}

/** "pho recipe | AU | 2000 per day | +35% | note" */
export function trendLine(item: TrendItem): string {
  const parts: string[] = [item.term, item.region ?? ""];
  if (item.volume != null) parts.push(item.period ? `${Math.round(item.volume)} per ${item.period}` : "");
  if (item.growth != null) parts.push(`${item.growth >= 0 ? "+" : ""}${Math.round(item.growth)}%`);
  if (item.growth_year != null) {
    parts.push(`${item.growth_year >= 0 ? "+" : ""}${Math.round(item.growth_year)}% on last year`);
  }
  parts.push(item.note ?? "");
  return parts
    .map((p) => p.split(/\s+/).join(" ").trim())
    .filter(Boolean)
    .join(" | ");
}
