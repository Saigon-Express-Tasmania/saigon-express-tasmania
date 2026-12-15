/**
 * Claude API calls for a blog post: research (web search), plan, write, and one revision when the code
 * checks (checks.ts) find problems. Shared by the command line (scripts/lib/blog-ai.mjs) and the
 * automation Edge Function, which each pass their own Anthropic client.
 *
 * The writing rules are shared with the admin AI assistant's Blog scope (scripts/blog-writing-rules.md),
 * and so are the date and season (../seo/season.ts, always Hobart time).
 *
 * Model: claude-opus-5-5 by default. Adaptive thinking is always on for this model; depth is set per
 * call with output_config.effort. Requests opt into the server-side refusal fallback
 * (server-side-fallback-2026-07-01, fallbacks: "default"), so a rare policy decline is retried on
 * another model inside the same call instead of failing the run.
 *
 * Runtime-neutral (Deno, Node): no npm or Node imports, erasable TypeScript only.
 */

import { hobartDateLabel, seasonNote } from "../seo/season.ts";
import { BLOG_CATEGORIES } from "./checks.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const CATEGORIES: string[] = [...BLOG_CATEGORIES];

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
// Models that accept fallbacks: "default".
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2", "claude-sonnet-5-5"]);

// USD per million tokens, for the cost estimate of each post.
const PRICES: Record<string, { input: number; output: number; cacheRead: number }> = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
const WEB_SEARCH_USD = 0.01;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** The kinds of post written without a person choosing: the command line's and the schedule's. */
export type WrittenType = "seo" | "recipe" | "news";
export type Effort = "low" | "medium" | "high";

// deno-lint-ignore no-explicit-any
type Json = any;

/** The part of the Anthropic SDK used here; both the npm and the Deno copy fit. */
export type AnthropicClient = {
  beta: { messages: { create(params: Json, options?: { signal?: AbortSignal }): Promise<Json> } };
};

export type ExistingPost = {
  slug: string;
  title: string;
  category: string;
  is_published: boolean;
  primary_keyword?: string | null;
  reference?: Json;
};

export type Source = { url: string; title: string; pageAge: string | null; cited: boolean };
export type Research = { notes: string; sources: Source[] };

export type Plan = {
  primary_keyword: string;
  secondary_keywords: string[];
  working_title: string;
  angle: string;
  category: string;
  outline: string[];
  photo_briefs: Array<{ query: string; shows: string }>;
  internal_links: string[];
  news_story_url: string;
};

export type Article = {
  title: string;
  excerpt: string;
  category: string;
  tags: string[];
  featured_photo: string;
  inline_photos: Array<{ slot: number; photo: string; alt: string }>;
  related_slugs: string[];
  content_markdown: string;
};

export type ImageBlock = { type: "image"; source: { type: "base64"; media_type: string; data: string } };

/** Photo candidates shown to the writer: a stock photo brief's results, or our own product photos. */
export type ShownPhotos = {
  heading?: string;
  brief?: { query: string; shows: string };
  candidates: Array<{ key: string; line: string; image?: ImageBlock | null }>;
};

export type Usage = {
  calls: number;
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
  webSearches: number;
  servedBy: string[];
};

/** One finished or failed API call, for a log. `request` is what was sent, images included. */
export type WriterCall = {
  step: string;
  model: string;
  effort: Effort;
  request: Json;
  message: Json | null;
  error: string | null;
  durationMs: number;
};

type CallOptions = { signal?: AbortSignal; effort?: Effort };

// ---------------------------------------------------------------------------
// Schemas (structured outputs)
// ---------------------------------------------------------------------------

export const str = (description?: string) => ({ type: "string", ...(description ? { description } : {}) });
export const list = (items: Json, description?: string) => ({ type: "array", items, ...(description ? { description } : {}) });
/** An object whose fields are all required, as structured outputs want. */
export const obj = (properties: Record<string, Json>) => ({
  type: "object",
  properties,
  required: Object.keys(properties),
  additionalProperties: false,
});

const PLAN_SCHEMA = obj({
  primary_keyword: str("The one search phrase this article targets, lowercase."),
  secondary_keywords: list(str(), "2-5 related search phrases to use naturally."),
  working_title: str(),
  angle: str("One or two sentences: what the article gives the reader that others don't."),
  category: { type: "string", enum: CATEGORIES },
  outline: list(str(), "The ## section headings, in order, with a few words on each."),
  photo_briefs: list(
    obj({
      query: str("2-4 plain English words for a stock photo search, no accents."),
      shows: str("What a suitable photo must show."),
    }),
    "2-3 briefs. The first is the cover photo.",
  ),
  internal_links: list(str(), "2-4 paths from the internal pages list that the article will link."),
  news_story_url: str("For a news post, the URL of the main story from the research notes; otherwise empty."),
});

const ARTICLE_SCHEMA = obj({
  title: str(),
  excerpt: str(),
  category: { type: "string", enum: CATEGORIES },
  tags: list(str()),
  featured_photo: str('Key of the cover photo candidate, e.g. "pexels:12345", or "" if none fits.'),
  inline_photos: list(
    obj({
      slot: { type: "integer", description: "N in the {{photo:N}} placeholder." },
      photo: str("Candidate key."),
      alt: str("Alt text describing what the photo shows."),
    }),
  ),
  related_slugs: list(str()),
  content_markdown: str(),
});

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

/** The shared writing rules without their leading HTML comment. */
export function stripRulesComment(rules: unknown): string {
  return String(rules ?? "").replace(/^\s*<!--[\s\S]*?-->\s*/, "").trim();
}

function systemPrompt(brandBrief: string, writingRules: string): string {
  return `You write articles for the blog (the "News" section) of Saigon Express Tasmania, a group of Vietnamese restaurants in Hobart, Tasmania, Australia. Each article should help the site rank in Google for food searches and be genuinely useful and enjoyable to read. Code checks the article after you write it, and a person reviews drafts, but write as if no one will edit it.

<brand_brief>
${brandBrief.trim()}
</brand_brief>

${stripRulesComment(writingRules)}

<output_field_names>
In your structured answer: featured_photo is the cover photo's key ("" for none), inline_photos the inline photos (slot, photo key, alt), related_slugs the related posts' slugs, content_markdown the body.
</output_field_names>`;
}

function listExisting(posts: ExistingPost[]): string {
  if (!posts.length) return "(none yet)";
  return posts
    .map((p) => {
      const keyword = p.primary_keyword || p.reference?.generated?.keyword;
      return `- ${p.title} (/news/${p.slug}, ${p.category}${keyword ? `, keyword: ${keyword}` : ""}${p.is_published ? "" : ", draft"})`;
    })
    .join("\n");
}

function listLinks(links: Array<{ path: string; label: string }>): string {
  return links.map((l) => `- ${l.path}  ${l.label}`).join("\n");
}

const TYPE_GUIDE: Record<WrittenType, string> = {
  seo: `Post type: SEO article for a keyword from our keyword list.
Choose ONE primary keyword from the candidate keywords (copy it exactly), unless a keyword is given below. The list is already in order of preference: keywords marked IN SEASON NOW first, then priority (P2 before P3). Prefer an early one, but skip any whose topic an existing post already covers, and vary the subject from the most recent posts. The notes column says what the keyword is for. Pick 2-5 secondary keywords from the related keywords. Category: FOOD GUIDE for food explainers and local guides, CATERING TIPS for catering and party planning, RECIPES if the article is mainly a recipe.`,
  recipe: `Post type: recipe for home cooks.
If candidate keywords are listed, choose ONE of them as the primary keyword (copy it exactly), preferring those marked IN SEASON NOW, and skipping any dish an existing post already covers. If none suit, or none are listed, choose a Vietnamese or broader Asian dish, or a dish built on Australian or Tasmanian produce that is in season now; prefer dishes connected to food we serve (see the brand brief and the menu pages in the internal pages list), with a primary keyword people search, e.g. "<dish> recipe". Category: RECIPES.`,
  news: `Post type: Australian food news.
Pick ONE story from the research notes: recent, accurate and interesting to food lovers in Tasmania. Plan an article that reports it faithfully and adds useful context (what it means for diners and home cooks, how it connects to Vietnamese or Asian food where that is natural). Don't pick a story an existing post already covers. Primary keyword: a phrase people would search about this story. Category: FOOD NEWS.`,
};

const dateLabel = (date: Date) => hobartDateLabel(date);

// ---------------------------------------------------------------------------
// Usage and answers
// ---------------------------------------------------------------------------

export function createUsage(): Usage {
  return { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, webSearches: 0, servedBy: [] };
}

export function addUsage(total: Usage, message: Json): void {
  const u = message.usage ?? {};
  total.calls += 1;
  total.input += u.input_tokens ?? 0;
  total.output += u.output_tokens ?? 0;
  total.cacheWrite += u.cache_creation_input_tokens ?? 0;
  total.cacheRead += u.cache_read_input_tokens ?? 0;
  total.webSearches += u.server_tool_use?.web_search_requests ?? 0;
  if (message.model && !total.servedBy.includes(message.model)) total.servedBy.push(message.model);
}

export function estimateCostUsd(usage: Usage, model: string): number {
  const p = PRICES[model] ?? PRICES[DEFAULT_MODEL];
  const tokens =
    usage.input * p.input + usage.cacheWrite * p.input * 1.25 + usage.cacheRead * p.cacheRead + usage.output * p.output;
  return Math.round((tokens / 1_000_000 + usage.webSearches * WEB_SEARCH_USD) * 1000) / 1000;
}

export function assertFinished(message: Json, step: string): void {
  if (message.stop_reason === "refusal") {
    const d = message.stop_details;
    throw new Error(`${step}: the model declined the request${d?.category ? ` (${d.category})` : ""}. ${d?.explanation ?? ""}`);
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error(`${step}: the response hit max_tokens before it finished.`);
  }
}

function textOf(message: Json): string {
  return (message.content as Json[])
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/** A structured answer as an object with every field the schema requires, else an error. */
export function parseAnswer<T>(message: Json, schema: { required: string[] }, step: string, name: string): T {
  let value: Json = null;
  try {
    value = JSON.parse(textOf(message));
  } catch {
    // Reported below.
  }
  if (!value || typeof value !== "object" || schema.required.some((field) => value[field] === undefined)) {
    throw new Error(`${step}: the response did not match the ${name} schema.`);
  }
  return value as T;
}

/** Sends one request with the model, the system prompt and the refusal fallback, and reports it to onCall. */
export function createCaller({ client, model, system, onCall }: {
  client: AnthropicClient;
  model: string;
  system: Json;
  onCall?: (call: WriterCall) => void | Promise<void>;
}) {
  return async function call(step: string, effort: Effort, params: Json, options: CallOptions = {}): Promise<Json> {
    const { output_config, ...rest } = params;
    const request: Json = {
      model,
      system,
      ...(FALLBACK_MODELS.has(model) ? { betas: [FALLBACK_BETA], fallbacks: "default" } : {}),
      ...rest,
      output_config: { effort: options.effort ?? effort, ...output_config },
    };
    const started = Date.now();
    const report = (message: Json | null, error: string | null) =>
      onCall?.({
        step,
        model,
        effort: request.output_config.effort,
        request,
        message,
        error,
        durationMs: Date.now() - started,
      });
    let message: Json;
    try {
      message = await client.beta.messages.create(request, options.signal ? { signal: options.signal } : undefined);
    } catch (error) {
      await report(null, error instanceof Error ? error.message : String(error));
      throw error;
    }
    await report(message, null);
    return message;
  };
}

// ---------------------------------------------------------------------------
// Writer
// ---------------------------------------------------------------------------

export type BlogWriter = ReturnType<typeof createBlogWriter>;

/**
 * @param options.onCall called after every API call (the Edge Function logs them in ai_interactions).
 */
export function createBlogWriter({
  client,
  model = DEFAULT_MODEL,
  brandBrief,
  writingRules = "",
  onCall,
}: {
  client: AnthropicClient;
  model?: string;
  brandBrief: string;
  writingRules?: string;
  onCall?: (call: WriterCall) => void | Promise<void>;
}) {
  const system = [{ type: "text", text: systemPrompt(brandBrief, writingRules), cache_control: { type: "ephemeral" } }];

  const call = createCaller({ client, model, system, onCall });

  /** One-token request to check the key and model. */
  async function ping(): Promise<{ model: string; text: string }> {
    const message = await call("ping", "low", {
      max_tokens: 64,
      messages: [{ role: "user", content: "Reply with the single word: ok" }],
    });
    return { model: message.model, text: textOf(message) };
  }

  /**
   * Web research with the web_search server tool. Returns plain-text notes and the sources seen.
   */
  async function research({
    type,
    keyword,
    topic,
    existingPosts,
    now,
    usage,
    maxSearches = 10,
    ...options
  }: {
    type: WrittenType;
    keyword?: string;
    topic?: string;
    existingPosts: ExistingPost[];
    now: Date;
    usage: Usage;
    maxSearches?: number;
  } & CallOptions): Promise<Research> {
    const ask =
      type === "news"
        ? `Find 3-5 food news stories from Australia published in the last 30 days (the more recent the better) that food lovers in Tasmania would want to read about: Tasmanian produce, food events and festivals, restaurant and dining news, Asian and Vietnamese food in Australia, food prices and supply, food trends.${topic ? `\nFocus: ${topic}` : ""}
Skip stories these existing posts already cover:
${listExisting(existingPosts)}`
        : `Research accurate, checkable facts for an article for readers in Hobart, Tasmania.${keyword ? `\nTarget keyword: ${keyword}` : ""}${topic ? `\nTopic: ${topic}` : ""}
Find what the article needs and could get wrong from memory: current names, dates, places, opening days and seasons for events, markets and local guides (this year's, not past years'); origins, history and regional variations for dishes and food culture. Prefer official and local sources (event and venue websites, councils, Tourism Tasmania, ABC) and say when a fact is from an earlier year.`;

    const messages: Json[] = [
      {
        role: "user",
        content: `Today is ${dateLabel(now)} in Hobart.
${ask}

Write research notes in plain text. For each story or source: headline or title, publication, publication date, URL, then 4-8 bullet points of key facts (names, places, numbers, dates) exactly as reported. Mark anything uncertain. End with a list of every URL you used.`,
      },
    ];
    const tools = [
      {
        type: "web_search_20260318",
        name: "web_search",
        max_uses: maxSearches,
        user_location: { type: "approximate", city: "Hobart", region: "Tasmania", country: "AU", timezone: "Australia/Hobart" },
      },
    ];

    let message: Json;
    for (let turn = 0; turn < 5; turn++) {
      message = await call("research", "medium", { max_tokens: 16000, tools, messages }, options);
      addUsage(usage, message);
      if (message.stop_reason !== "pause_turn") break;
      // A long server-tool turn paused: send it back so the server continues it.
      messages.push({ role: "assistant", content: message.content });
    }
    assertFinished(message, "research");
    if (message.stop_reason === "pause_turn") throw new Error("research: web search did not finish after 5 turns.");

    const sources = new Map<string, Source>();
    for (const turnMessage of [message, ...messages.filter((m) => m.role === "assistant").map((m) => ({ content: m.content }))]) {
      for (const block of turnMessage.content) {
        if (block.type === "web_search_tool_result" && Array.isArray(block.content)) {
          for (const r of block.content) {
            if (r.url && !sources.has(r.url)) sources.set(r.url, { url: r.url, title: r.title ?? "", pageAge: r.page_age ?? null, cited: false });
          }
        }
        if (block.type === "text" && Array.isArray(block.citations)) {
          for (const c of block.citations) {
            if (!c.url) continue;
            const s = sources.get(c.url) ?? { url: c.url, title: c.title ?? "", pageAge: null, cited: false };
            s.cited = true;
            sources.set(c.url, s);
          }
        }
      }
    }
    // URLs the notes mention, even if the search result block listed them differently.
    const notes = textOf(message);
    for (const m of notes.matchAll(/https?:\/\/[^\s)\]>"']+/g)) {
      const url = m[0].replace(/[.,;:]+$/, "");
      if (!sources.has(url)) sources.set(url, { url, title: "", pageAge: null, cited: true });
    }
    return { notes, sources: [...sources.values()] };
  }

  async function plan({
    type,
    now,
    keyword,
    topic,
    candidateLines = [],
    relatedKeywords,
    trendLines = [],
    researchNotes,
    existingPosts,
    links,
    usage,
    ...options
  }: {
    type: WrittenType;
    now: Date;
    keyword?: string;
    topic?: string;
    candidateLines?: string[];
    relatedKeywords?: string[];
    trendLines?: string[];
    researchNotes?: string;
    existingPosts: ExistingPost[];
    links: Array<{ path: string; label: string }>;
    usage: Usage;
  } & CallOptions): Promise<Plan> {
    const parts = [
      `Today is ${dateLabel(now)} in Hobart. ${seasonNote(now)}`,
      TYPE_GUIDE[type],
      keyword ? `Use this primary keyword: "${keyword}".` : "",
      topic ? `The article should be about: ${topic}` : "",
      candidateLines.length
        ? `<candidate_keywords>\nkeyword | priority | category | season | monthly searches | notes\n${candidateLines.map((l) => `- ${l}`).join("\n")}\n</candidate_keywords>`
        : "",
      relatedKeywords?.length ? `<related_keywords>\n${relatedKeywords.join("\n")}\n</related_keywords>` : "",
      trendLines.length
        ? `<search_trends>\nWhat people search now (Google, Bing, YouTube and others). Signals, not facts: use one only if it fits our food and readers, and skip unrelated topics (sport, celebrities, politics).\n${trendLines.map((l) => `- ${l}`).join("\n")}\n</search_trends>`
        : "",
      researchNotes ? `<research_notes>\n${researchNotes}\n</research_notes>` : "",
      `<existing_posts>\n${listExisting(existingPosts)}\n</existing_posts>`,
      `<internal_pages>\n${listLinks(links)}\n</internal_pages>`,
      "Plan the article. Photo briefs: the first is the cover photo; stock libraries work best with simple queries such as \"pho noodle soup\" or \"rice paper rolls\". Photos of our own products that match the briefs and the keyword are found for the writer too.",
    ];
    const message = await call(
      "plan",
      "low",
      {
        max_tokens: 16000,
        output_config: { format: { type: "json_schema", schema: PLAN_SCHEMA } },
        messages: [{ role: "user", content: parts.filter(Boolean).join("\n\n") }],
      },
      options,
    );
    addUsage(usage, message);
    assertFinished(message, "plan");
    return parseAnswer<Plan>(message, PLAN_SCHEMA, "plan", "plan");
  }

  /**
   * Writes the article. Each photo candidate is shown with its thumbnail (photoGroups[].candidates[].image),
   * so the writer sees what a photo shows instead of trusting the library's description.
   * Returns the article and the conversation, for revise().
   */
  async function write({
    usage,
    signal,
    effort,
    ...input
  }: WriteInput & { usage: Usage } & CallOptions): Promise<{ article: Article; messages: Json[] }> {
    const messages = writeMessages(input);
    const article = await writeCall(messages, usage, "write", { signal, effort });
    return { article, messages };
  }

  /** One more go with the problems the checks found. */
  async function revise({
    messages,
    article,
    problems,
    usage,
    ...options
  }: {
    messages: Json[];
    article: Article;
    problems: string[];
    usage: Usage;
  } & CallOptions): Promise<Article> {
    const next = [
      ...messages,
      { role: "assistant", content: JSON.stringify(article) },
      {
        role: "user",
        content: `Checks on your article found these problems:\n${problems.map((p) => `- ${p}`).join("\n")}\n\nReturn the whole article again with every problem fixed. Keep what was fine, and keep following the writing rules.`,
      },
    ];
    return await writeCall(next, usage, "revise", options);
  }

  async function writeCall(messages: Json[], usage: Usage, step: string, options: CallOptions): Promise<Article> {
    const message = await call(
      step,
      "high",
      {
        max_tokens: 20000,
        output_config: { format: { type: "json_schema", schema: ARTICLE_SCHEMA } },
        messages,
      },
      options,
    );
    addUsage(usage, message);
    assertFinished(message, step);
    return parseAnswer<Article>(message, ARTICLE_SCHEMA, step, "article");
  }

  return { model, ping, research, plan, write, revise };
}

export type WriteInput = {
  type: WrittenType;
  now: Date;
  planResult: Plan;
  researchNotes?: string;
  photoGroups: ShownPhotos[];
  existingPosts: ExistingPost[];
  links: Array<{ path: string; label: string }>;
};

/** The conversation that asks for the article; revise() continues it, so it must be built the same way. */
export function writeMessages({ type, now, planResult, researchNotes, photoGroups, existingPosts, links }: WriteInput): Json[] {
  const blocks: Json[] = [];
  const text = (value: string) => value && blocks.push({ type: "text", text: value });
  text(
    [
      `Today is ${dateLabel(now)} in Hobart. ${seasonNote(now)}`,
      TYPE_GUIDE[type],
      `<plan>\n${JSON.stringify(planResult, null, 2)}\n</plan>`,
      researchNotes ? `<research_notes>\n${researchNotes}\n</research_notes>` : "",
      "<photo_candidates>\nChoose photos only from these keys, for any slot. Each line is followed by the photo itself where it could be fetched: go by what you see, not only the description. \"catalogue:\" keys are our own product photos.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  photoGroups.forEach((g, i) => {
    const label = g.heading ?? `Brief ${i + 1} (${i === 0 ? "cover photo" : "inline photo"}): "${g.brief?.query}", should show: ${g.brief?.shows}`;
    text(`\n${label}${g.candidates.length ? "" : "\n- (no results)"}`);
    for (const c of g.candidates) {
      text(`- ${c.line}`);
      if (c.image) blocks.push(c.image);
    }
  });
  text(
    [
      "</photo_candidates>",
      `<existing_posts>\n${listExisting(existingPosts)}\n</existing_posts>`,
      `<internal_pages>\n${listLinks(links)}\n</internal_pages>`,
      "Write the article now, following the plan, the writing rules and the markdown format.",
    ].join("\n\n"),
  );
  // Cached, so that a revision reads all of this from the cache.
  blocks[blocks.length - 1].cache_control = { type: "ephemeral" };
  return [{ role: "user", content: blocks }];
}
