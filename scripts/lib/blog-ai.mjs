/**
 * Claude API calls for the blog post generator: research (web search), plan, write, and one revision
 * when the code checks (scripts/lib/blog/checks.ts) find problems.
 *
 * The writing rules are shared with the admin AI assistant's Blog scope (scripts/blog-writing-rules.md),
 * and so are the date and season (supabase/functions/_shared/seo/season.ts, always Hobart time).
 *
 * Model: claude-opus-5-5 by default (override with --model). Adaptive thinking is always on for
 * this model; depth is set per call with output_config.effort. Requests opt into the server-side
 * refusal fallback (server-side-fallback-2026-07-01, fallbacks: "default"), so a rare policy decline
 * is retried on another model inside the same call instead of failing the run.
 */

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";

import { hobartDateLabel, seasonNote } from "../../supabase/functions/_shared/seo/season.ts";
import { BLOG_CATEGORIES } from "./blog/checks.ts";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const CATEGORIES = [...BLOG_CATEGORIES];

const FALLBACK_BETA = "server-side-fallback-2026-07-01";
// Models that accept fallbacks: "default".
const FALLBACK_MODELS = new Set(["claude-opus-5-5", "claude-opus-5", "claude-fable-5-1", "claude-fable-5-2", "claude-sonnet-5-5"]);

// USD per million tokens, for the cost estimate printed after each post.
const PRICES = {
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5": { input: 5, output: 25, cacheRead: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01 },
};
const WEB_SEARCH_USD = 0.01;

// ---------------------------------------------------------------------------
// Schemas (structured outputs)
// ---------------------------------------------------------------------------

const PlanSchema = z.object({
  primary_keyword: z.string().describe("The one search phrase this article targets, lowercase."),
  secondary_keywords: z.array(z.string()).describe("2-5 related search phrases to use naturally."),
  working_title: z.string(),
  angle: z.string().describe("One or two sentences: what the article gives the reader that others don't."),
  category: z.enum(CATEGORIES),
  outline: z.array(z.string()).describe("The ## section headings, in order, with a few words on each."),
  photo_briefs: z
    .array(
      z.object({
        query: z.string().describe("2-4 plain English words for a stock photo search, no accents."),
        shows: z.string().describe("What a suitable photo must show."),
      }),
    )
    .describe("2-3 briefs. The first is the cover photo."),
  internal_links: z.array(z.string()).describe("2-4 paths from the internal pages list that the article will link."),
  news_story_url: z.string().describe("For a news post, the URL of the main story from the research notes; otherwise empty."),
});

const ArticleSchema = z.object({
  title: z.string(),
  excerpt: z.string(),
  category: z.enum(CATEGORIES),
  tags: z.array(z.string()),
  featured_photo: z.string().describe('Key of the cover photo candidate, e.g. "pexels:12345", or "" if none fits.'),
  inline_photos: z.array(
    z.object({
      slot: z.number().int().describe("N in the {{photo:N}} placeholder."),
      photo: z.string().describe("Candidate key."),
      alt: z.string().describe("Alt text describing what the photo shows."),
    }),
  ),
  related_slugs: z.array(z.string()),
  content_markdown: z.string(),
});

// ---------------------------------------------------------------------------
// Prompts
// ---------------------------------------------------------------------------

/** The shared writing rules without their leading HTML comment. */
export function stripRulesComment(rules) {
  return String(rules ?? "").replace(/^\s*<!--[\s\S]*?-->\s*/, "").trim();
}

function systemPrompt(brandBrief, writingRules) {
  return `You write articles for the blog (the "News" section) of Saigon Express Tasmania, a group of Vietnamese restaurants in Hobart, Tasmania, Australia. Each article should help the site rank in Google for food searches and be genuinely useful and enjoyable to read. Code checks the article after you write it, and a person reviews drafts, but write as if no one will edit it.

<brand_brief>
${brandBrief.trim()}
</brand_brief>

${stripRulesComment(writingRules)}

<output_field_names>
In your structured answer: featured_photo is the cover photo's key ("" for none), inline_photos the inline photos (slot, photo key, alt), related_slugs the related posts' slugs, content_markdown the body.
</output_field_names>`;
}

function listExisting(posts) {
  if (!posts.length) return "(none yet)";
  return posts
    .map((p) => {
      const keyword = p.primary_keyword || p.reference?.generated?.keyword;
      return `- ${p.title} (/news/${p.slug}, ${p.category}${keyword ? `, keyword: ${keyword}` : ""}${p.is_published ? "" : ", draft"})`;
    })
    .join("\n");
}

function listLinks(links) {
  return links.map((l) => `- ${l.path}  ${l.label}`).join("\n");
}

const TYPE_GUIDE = {
  seo: `Post type: SEO article for a keyword from our keyword list.
Choose ONE primary keyword from the candidate keywords (copy it exactly), unless a keyword is given below. The list is already in order of preference: keywords marked IN SEASON NOW first, then priority (P2 before P3). Prefer an early one, but skip any whose topic an existing post already covers, and vary the subject from the most recent posts. The notes column says what the keyword is for. Pick 2-5 secondary keywords from the related keywords. Category: FOOD GUIDE for food explainers and local guides, CATERING TIPS for catering and party planning, RECIPES if the article is mainly a recipe.`,
  recipe: `Post type: recipe for home cooks.
If candidate keywords are listed, choose ONE of them as the primary keyword (copy it exactly), preferring those marked IN SEASON NOW, and skipping any dish an existing post already covers. If none suit, or none are listed, choose a Vietnamese or broader Asian dish, or a dish built on Australian or Tasmanian produce that is in season now; prefer dishes connected to food we serve (see the brand brief and the menu pages in the internal pages list), with a primary keyword people search, e.g. "<dish> recipe". Category: RECIPES.`,
  news: `Post type: Australian food news.
Pick ONE story from the research notes: recent, accurate and interesting to food lovers in Tasmania. Plan an article that reports it faithfully and adds useful context (what it means for diners and home cooks, how it connects to Vietnamese or Asian food where that is natural). Don't pick a story an existing post already covers. Primary keyword: a phrase people would search about this story. Category: FOOD NEWS.`,
};

const dateLabel = (date) => hobartDateLabel(date);

// ---------------------------------------------------------------------------
// Client and helpers
// ---------------------------------------------------------------------------

export function createUsage() {
  return { calls: 0, input: 0, output: 0, cacheWrite: 0, cacheRead: 0, webSearches: 0, servedBy: [] };
}

function addUsage(total, message) {
  const u = message.usage ?? {};
  total.calls += 1;
  total.input += u.input_tokens ?? 0;
  total.output += u.output_tokens ?? 0;
  total.cacheWrite += u.cache_creation_input_tokens ?? 0;
  total.cacheRead += u.cache_read_input_tokens ?? 0;
  total.webSearches += u.server_tool_use?.web_search_requests ?? 0;
  if (message.model && !total.servedBy.includes(message.model)) total.servedBy.push(message.model);
}

export function estimateCostUsd(usage, model) {
  const p = PRICES[model] ?? PRICES[DEFAULT_MODEL];
  const tokens =
    usage.input * p.input + usage.cacheWrite * p.input * 1.25 + usage.cacheRead * p.cacheRead + usage.output * p.output;
  return Math.round((tokens / 1_000_000 + usage.webSearches * WEB_SEARCH_USD) * 1000) / 1000;
}

function assertFinished(message, step) {
  if (message.stop_reason === "refusal") {
    const d = message.stop_details;
    throw new Error(`${step}: the model declined the request${d?.category ? ` (${d.category})` : ""}. ${d?.explanation ?? ""}`);
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error(`${step}: the response hit max_tokens before it finished.`);
  }
}

function textOf(message) {
  return message.content
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
}

/**
 * @param {{model?: string, brandBrief: string, writingRules?: string, apiKey?: string}} options
 */
export function createBlogWriter({ model = DEFAULT_MODEL, brandBrief, writingRules = "", apiKey }) {
  if (!apiKey && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error("No Anthropic API key: save one in the admin (Settings → AI assistant) or add ANTHROPIC_API_KEY to .env.local.");
  }
  const client = new Anthropic({ ...(apiKey ? { apiKey } : {}), maxRetries: 3 });
  const system = [{ type: "text", text: systemPrompt(brandBrief, writingRules), cache_control: { type: "ephemeral" } }];

  function base() {
    const params = { model, system };
    if (FALLBACK_MODELS.has(model)) {
      params.betas = [FALLBACK_BETA];
      params.fallbacks = "default";
    }
    return params;
  }

  /** One-token request to check the key and model. */
  async function ping() {
    const message = await client.beta.messages.create({
      ...base(),
      max_tokens: 64,
      output_config: { effort: "low" },
      messages: [{ role: "user", content: "Reply with the single word: ok" }],
    });
    return { model: message.model, text: textOf(message) };
  }

  /**
   * Web research with the web_search server tool. Returns plain-text notes and the sources seen.
   */
  async function research({ type, keyword, topic, existingPosts, now, usage }) {
    const ask =
      type === "news"
        ? `Find 3-5 food news stories from Australia published in the last 30 days (the more recent the better) that food lovers in Tasmania would want to read about: Tasmanian produce, food events and festivals, restaurant and dining news, Asian and Vietnamese food in Australia, food prices and supply, food trends.${topic ? `\nFocus: ${topic}` : ""}
Skip stories these existing posts already cover:
${listExisting(existingPosts)}`
        : `Research accurate, checkable facts for an article for readers in Hobart, Tasmania.${keyword ? `\nTarget keyword: ${keyword}` : ""}${topic ? `\nTopic: ${topic}` : ""}
Find what the article needs and could get wrong from memory: current names, dates, places, opening days and seasons for events, markets and local guides (this year's, not past years'); origins, history and regional variations for dishes and food culture. Prefer official and local sources (event and venue websites, councils, Tourism Tasmania, ABC) and say when a fact is from an earlier year.`;

    const messages = [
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
        max_uses: 10,
        user_location: { type: "approximate", city: "Hobart", region: "Tasmania", country: "AU", timezone: "Australia/Hobart" },
      },
    ];

    let message;
    for (let turn = 0; turn < 5; turn++) {
      message = await client.beta.messages.create({
        ...base(),
        max_tokens: 16000,
        output_config: { effort: "medium" },
        tools,
        messages,
      });
      addUsage(usage, message);
      if (message.stop_reason !== "pause_turn") break;
      // A long server-tool turn paused: send it back so the server continues it.
      messages.push({ role: "assistant", content: message.content });
    }
    assertFinished(message, "research");
    if (message.stop_reason === "pause_turn") throw new Error("research: web search did not finish after 5 turns.");

    const sources = new Map();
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

  async function plan({ type, now, keyword, topic, candidateLines = [], relatedKeywords, trendLines = [], researchNotes, existingPosts, links, usage }) {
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
    const message = await client.beta.messages.parse({
      ...base(),
      max_tokens: 16000,
      output_config: { effort: "low", format: betaZodOutputFormat(PlanSchema) },
      messages: [{ role: "user", content: parts.filter(Boolean).join("\n\n") }],
    });
    addUsage(usage, message);
    assertFinished(message, "plan");
    if (!message.parsed_output) throw new Error("plan: the response did not match the plan schema.");
    return message.parsed_output;
  }

  /**
   * Writes the article. Each photo candidate is shown with its thumbnail (photoGroups[].candidates[].image),
   * so the writer sees what a photo shows instead of trusting the library's description.
   * Returns the article and the conversation, for revise().
   */
  async function write({ type, now, planResult, researchNotes, photoGroups, existingPosts, links, usage }) {
    const blocks = [];
    const text = (value) => value && blocks.push({ type: "text", text: value });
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
      const label = g.heading ?? `Brief ${i + 1} (${i === 0 ? "cover photo" : "inline photo"}): "${g.brief.query}", should show: ${g.brief.shows}`;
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

    const messages = [{ role: "user", content: blocks }];
    const article = await writeCall(messages, usage, "write");
    return { article, messages };
  }

  /** One more go with the problems the checks found. */
  async function revise({ messages, article, problems, usage }) {
    const next = [
      ...messages,
      { role: "assistant", content: JSON.stringify(article) },
      {
        role: "user",
        content: `Checks on your article found these problems:\n${problems.map((p) => `- ${p}`).join("\n")}\n\nReturn the whole article again with every problem fixed. Keep what was fine, and keep following the writing rules.`,
      },
    ];
    return writeCall(next, usage, "revise");
  }

  async function writeCall(messages, usage, step) {
    const message = await client.beta.messages.parse({
      ...base(),
      max_tokens: 20000,
      output_config: { effort: "high", format: betaZodOutputFormat(ArticleSchema) },
      messages,
    });
    addUsage(usage, message);
    assertFinished(message, step);
    if (!message.parsed_output) throw new Error(`${step}: the response did not match the article schema.`);
    return message.parsed_output;
  }

  return { model, ping, research, plan, write, revise };
}
