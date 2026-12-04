/**
 * Claude API calls for the blog post generator: research (web search), plan, write.
 *
 * Model: claude-opus-5-5 by default (override with --model). Adaptive thinking is always on for
 * this model; depth is set per call with output_config.effort. Requests opt into the server-side
 * refusal fallback (server-side-fallback-2026-07-01, fallbacks: "default"), so a rare policy decline
 * is retried on another model inside the same call instead of failing the run.
 */

import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";

export const DEFAULT_MODEL = "claude-opus-5-5";
export const CATEGORIES = ["FOOD GUIDE", "RECIPES", "FOOD NEWS", "CATERING TIPS"];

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
  catalogue_photos: z
    .array(z.string())
    .describe("0-5 ids from <our_product_photos> whose photo shows what the article is about; [] if none fit or there is no list."),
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

function systemPrompt(brandBrief) {
  return `You write articles for the blog (the "News" section) of Saigon Express Tasmania, a group of Vietnamese restaurants in Hobart, Tasmania, Australia. Each article should help the site rank in Google for food searches and be genuinely useful and enjoyable to read. A person reviews the published result, but write as if no one will edit it.

<brand_brief>
${brandBrief.trim()}
</brand_brief>

<writing_rules>
- Australian English spelling and vocabulary (flavour, colour, capsicum, coriander, spring onion, takeaway, barbecue).
- Readers are curious home cooks, Hobart locals and visitors to Tasmania. Tone: warm, knowledgeable and plain-spoken, like a friendly cook explaining their food. Avoid filler and hype ("delve", "elevate", "culinary journey", "tantalising", "mouth-watering", "nestled", "hidden gem", "look no further", "in today's world", "whether you're a ... or a ...").
- Length: 900 to 1,400 words of body text.
- Structure: a 2-3 sentence intro, then sections with ## headings and ### subheadings where useful. Short paragraphs of 2-4 sentences. Lists where they help scanning. No H1 and no title at the top: the page already shows the title.
- SEO: use the primary keyword naturally in the title, in the first 100 words, and in at least one ## heading. Work the secondary keywords in where they fit. Never stuff keywords or repeat a phrase unnaturally.
- Vietnamese dish names: unaccented in the title (banh mi, pho, bun cha), because that is what Australians search. Accented in the body (bánh mì, phở, bún chả).
- Facts: never invent statistics, quotes, prices, opening hours, awards, dates, names or business details. For a news article, use only facts from the research notes, and link the source the first time you use it, e.g. [ABC News](https://...). Leave out anything uncertain.
- Time: the post stays online for months, so give dates as dates ("Friday 11 December 2026"). Never "today", "tonight", "this weekend", "next week" or "this year" without the year.
- Saigon Express: mention it only where it helps the reader (where to try a dish, catering for a gathering), using only facts from the brand brief. Never claim a specific menu item, price or service that the brand brief or the internal pages list doesn't show. End with one short, low-key call to action that links an internal page.
- Internal links: 2-4 markdown links to paths from the internal pages list, e.g. [our pho](/menu/beef-pho). Descriptive anchor text, never "click here". Only paths from the list.
- External links: only URLs that appear in the research notes. If there are no research notes, no external links.
- Recipes: after the intro, one line with Serves, Prep time and Cook time. "## Ingredients" as bullet lists (metric: g, ml, tbsp, tsp; ingredients from Australian supermarkets or Asian grocers, with a swap for anything hard to find). "## Method" as a numbered list. Then tips: make ahead, storage, variations, food safety where relevant.
- Question keywords ("what is pho", "how much catering for 50 people"): answer the question directly in the first paragraph, then expand. Finish with "## FAQs": 3-4 ### questions, each answered in 1-3 sentences.
- Health and diet: no medical or weight-loss claims. Remind readers to check allergens where it matters.
</writing_rules>

<markdown_format>
- Plain markdown only: ## and ### headings, paragraphs, **bold**, *italic*, "- " bullet lists, "1. " numbered lists, [links](url). No HTML, no tables, no markdown images, no horizontal rules, no H1.
- Photos: write {{photo:N}} alone on its own line where inline photo N appears, between sections (never inside a list or a sentence). N is the slot number you give the photo in inline_photos. The cover photo is not placed in the body.
</markdown_format>

<output_fields>
- title: at most 55 characters where possible (the site appends " | Saigon Express Tasmania"), primary keyword near the start, specific and honest, no clickbait.
- excerpt: 140-155 characters, one or two sentences, includes the primary keyword. It is the meta description and the summary on the news cards.
- category: one of the allowed values.
- tags: 5-10 short, capitalised keywords, no "#".
- featured_photo: the key of the best cover photo among the candidates. Pick a photo only if its description plausibly matches the article: the wrong dish is worse than no photo, so return "" if nothing fits. The cover is shown cropped to 16:9, so prefer a landscape photo for it.
- inline_photos: 0-2 photos (never the cover photo again), each with its slot number, its candidate key, and alt text of at most 120 characters describing what the photo shows.
- Our own photos (keys starting with "catalogue:") show a real Saigon Express menu item, catering pack or wholesale product, and the caption under them names and links it. Prefer one over a stock photo when it shows the dish or product that the article or that section is about, and mention that item nearby, linking its page if it is in the internal pages list. Say only what its line shows (its name, and that it is on our menu, catering menu or wholesale range): nothing about where we source it or how we make it. Never present one as the reader's home cooking, another business's food or a photo of an event. A square one suits an inline slot better than the cover.
- related_slugs: 0-3 slugs of existing posts that are genuinely related; [] if none.
</output_fields>`;
}

function listExisting(posts) {
  if (!posts.length) return "(none yet)";
  return posts
    .map((p) => `- ${p.title} (/news/${p.slug}, ${p.category}${p.is_published ? "" : ", draft"})`)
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

function seasonNote(date) {
  const month = date.getMonth() + 1;
  const season =
    month === 12 || month <= 2 ? "summer" : month <= 5 ? "autumn" : month <= 8 ? "winter" : "spring";
  const events = [];
  if (month >= 11 || month === 1) events.push("Christmas and end-of-year parties and catering (25 December)");
  if (month === 12 || month === 1) events.push("summer food festivals on the Hobart waterfront (check names and dates with research)");
  if (month === 12 || month <= 2) events.push("Lunar New Year / Tết on 6 February 2027");
  if (month >= 6 && month <= 8) events.push("cold weather: soups and noodle bowls are in demand");
  return `It is ${season} in Tasmania (southern hemisphere).${events.length ? ` Coming up: ${events.join("; ")}.` : ""}`;
}

function dateLabel(date) {
  return date.toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Australia/Hobart",
  });
}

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
 * @param {{model?: string, brandBrief: string}} options
 */
export function createBlogWriter({ model = DEFAULT_MODEL, brandBrief }) {
  if (!process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error("Missing ANTHROPIC_API_KEY (add it to .env.local).");
  }
  const client = new Anthropic({ maxRetries: 3 });
  const system = [{ type: "text", text: systemPrompt(brandBrief), cache_control: { type: "ephemeral" } }];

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
        type: "web_search_20260209",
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

  async function plan({ type, now, keyword, topic, candidates, relatedKeywords, researchNotes, existingPosts, links, catalogueLines = [], usage }) {
    const parts = [
      `Today is ${dateLabel(now)} in Hobart. ${seasonNote(now)}`,
      TYPE_GUIDE[type],
      keyword ? `Use this primary keyword: "${keyword}".` : "",
      topic ? `The article should be about: ${topic}` : "",
      candidates?.length
        ? `<candidate_keywords>\n${candidates
            .map((c) => `- ${c.keyword} | ${c.priority} | ${c.category}${c.inSeason ? " | IN SEASON NOW" : ""}${c.notes ? ` | ${c.notes}` : ""}`)
            .join("\n")}\n</candidate_keywords>`
        : "",
      relatedKeywords?.length ? `<related_keywords>\n${relatedKeywords.join("\n")}\n</related_keywords>` : "",
      researchNotes ? `<research_notes>\n${researchNotes}\n</research_notes>` : "",
      `<existing_posts>\n${listExisting(existingPosts)}\n</existing_posts>`,
      `<internal_pages>\n${listLinks(links)}\n</internal_pages>`,
      catalogueLines.length
        ? `<our_product_photos>\nPhotos of our own products (id | what it is | category). Some names are shorthand, e.g. BBH = bún bò Huế.\n${catalogueLines.join("\n")}\n</our_product_photos>`
        : "",
      [
        "Plan the article. Photo briefs: the first is the cover photo; stock libraries work best with simple queries such as \"pho noodle soup\" or \"rice paper rolls\".",
        catalogueLines.length
          ? "In catalogue_photos, pick our own product photos that show the dish the article is about or a close variant, a catering pack for a catering topic, or something we sell that the article uses. The writer sees them next to the stock results."
          : "",
      ].filter(Boolean).join(" "),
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

  async function write({ type, now, planResult, researchNotes, photoGroups, existingPosts, links, usage }) {
    const photoText = photoGroups
      .map((g, i) => {
        const list = g.candidates.length ? g.candidates.map((c) => `- ${c.line}`).join("\n") : "- (no results)";
        if (g.heading) return `${g.heading}\n${list}`;
        const label = i === 0 ? "cover photo" : "inline photo";
        return `Brief ${i + 1} (${label}): "${g.brief.query}", should show: ${g.brief.shows}\n${list}`;
      })
      .join("\n\n");

    const parts = [
      `Today is ${dateLabel(now)} in Hobart. ${seasonNote(now)}`,
      TYPE_GUIDE[type],
      `<plan>\n${JSON.stringify(planResult, null, 2)}\n</plan>`,
      researchNotes ? `<research_notes>\n${researchNotes}\n</research_notes>` : "",
      `<photo_candidates>\nChoose photos only from these keys, for any slot. Stock library descriptions can be vague; "catalogue:" keys are our own product photos.\n\n${photoText}\n</photo_candidates>`,
      `<existing_posts>\n${listExisting(existingPosts)}\n</existing_posts>`,
      `<internal_pages>\n${listLinks(links)}\n</internal_pages>`,
      "Write the article now, following the plan, the writing rules and the markdown format.",
    ];
    const message = await client.beta.messages.parse({
      ...base(),
      max_tokens: 20000,
      output_config: { effort: "high", format: betaZodOutputFormat(ArticleSchema) },
      messages: [{ role: "user", content: parts.filter(Boolean).join("\n\n") }],
    });
    addUsage(usage, message);
    assertFinished(message, "write");
    if (!message.parsed_output) throw new Error("write: the response did not match the article schema.");
    return message.parsed_output;
  }

  return { model, ping, research, plan, write };
}
