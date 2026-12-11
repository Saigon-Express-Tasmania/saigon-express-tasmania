/**
 * Checks a written post against the rules in scripts/blog-writing-rules.md before it is saved.
 * Errors are sent back to the writer to fix; warnings are shown to the person who reviews the post.
 *
 * Used by the command-line generator and the admin AI assistant's Blog scope.
 */

import {
  isQuestionKeyword,
  keywordTokens,
  normalizeKeyword,
} from "../../../supabase/functions/_shared/seo/keywords.ts";
import { articleHeadings, htmlToText, type RenderResult, wordCount } from "./article.ts";

export const BLOG_CATEGORIES = ["FOOD GUIDE", "RECIPES", "FOOD NEWS", "CATERING TIPS"] as const;
export type BlogCategory = (typeof BLOG_CATEGORIES)[number];
export const POST_TYPES = ["seo", "recipe", "news", "guide"] as const;
export type PostType = (typeof POST_TYPES)[number];

/** The site appends this to every post title. */
export const TITLE_SUFFIX = " | Saigon Express Tasmania";

const HYPE = [
  "delve",
  "elevate",
  "culinary journey",
  "tantalising",
  "tantalizing",
  "mouth-watering",
  "mouthwatering",
  "nestled",
  "hidden gem",
  "look no further",
  "in today's world",
  "whether you're a",
  "embark",
  "symphony of flavours",
  "taste buds dancing",
];

const RELATIVE_TIME = /\b(today|tonight|tomorrow|yesterday|this (?:weekend|week|month|year)|next (?:week|weekend|month|year)|last (?:week|weekend|month|year))\b/i;

export type ArticleDraft = {
  title: string;
  excerpt: string;
  category: string;
  tags: string[];
  primaryKeyword: string;
  postType?: PostType;
  markdown: string;
  render: RenderResult;
  /** Slots of the new inline photos that were given. */
  photoSlotsGiven?: number[];
  hasCover: boolean;
  /** Alt texts of the cover and inline photos. */
  alts?: string[];
};

export type CheckReport = { errors: string[]; warnings: string[]; wordCount: number };

const textWords = (text: string) =>
  normalizeKeyword(text)
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
const fold = (w: string) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);

/**
 * Whether a text uses a keyword: the phrase itself, or each of its meaningful words (plurals folded,
 * accents ignored, so "Bánh mì fillings" uses "banh mi filling"). A place in the keyword must be there too.
 */
export function keywordInText(keyword: string, text: string): boolean {
  const phrase = textWords(keyword).join(" ");
  if (!phrase) return false;
  const words = textWords(text);
  if (` ${words.join(" ")} `.includes(` ${phrase} `)) return true;
  const needed = [
    ...keywordTokens(keyword),
    ...textWords(keyword).filter((w) => w === "hobart" || w === "tasmania"),
  ];
  if (!needed.length) return false;
  const have = new Set(words.map(fold));
  return needed.every((w) => have.has(fold(w)));
}

/** The HTML after the first <h2> matching `heading`, up to the next <h2>. */
function section(html: string, heading: RegExp) {
  const headings = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)];
  const index = headings.findIndex((m) => heading.test(htmlToText(m[1])));
  if (index === -1) return null;
  const start = (headings[index].index ?? 0) + headings[index][0].length;
  return { at: headings[index].index ?? 0, html: html.slice(start, headings[index + 1]?.index ?? html.length) };
}

const listItemCount = (html: string) => (html.match(/<li\b/gi) ?? []).length;

export function checkArticle(draft: ArticleDraft): CheckReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const { render, primaryKeyword: keyword } = draft;
  const html = render.html;
  const words = wordCount(html);
  const isRecipe = draft.category === "RECIPES" || draft.postType === "recipe";
  const isNews = draft.category === "FOOD NEWS" || draft.postType === "news";

  if (!(BLOG_CATEGORIES as readonly string[]).includes(draft.category)) {
    errors.push(`Category must be one of ${BLOG_CATEGORIES.join(", ")}.`);
  }
  if (!draft.title.trim()) errors.push("The title is empty.");

  // Length
  if (words < 700) errors.push(`The article has only ${words} words; write at least 900.`);
  else if (words < 900 || words > 1400) warnings.push(`${words} words (aim for 900-1,400).`);

  // Keyword placement
  if (!keyword.trim()) {
    errors.push("No primary keyword.");
  } else {
    if (!keywordInText(keyword, draft.title)) errors.push(`The title does not use the primary keyword "${keyword}".`);
    const opening = htmlToText(html).split(" ").slice(0, 100).join(" ");
    if (!keywordInText(keyword, opening)) {
      errors.push(`The first 100 words do not use the primary keyword "${keyword}".`);
    }
    const h2s = articleHeadings(html).filter((h) => h.level === 2);
    if (!h2s.some((h) => keywordInText(keyword, h.text))) {
      errors.push(`No ## heading uses the primary keyword "${keyword}".`);
    }
    if (draft.excerpt && !keywordInText(keyword, draft.excerpt)) {
      warnings.push("The excerpt does not use the primary keyword.");
    }
  }

  // Structure
  if (/^\s*#\s/.test(draft.markdown)) {
    errors.push("Remove the # title line at the top: the page already shows the title.");
  } else if (render.stripped.includes("h1")) {
    warnings.push("A # heading was turned into ##.");
  }
  const strippedLabels: Record<string, string> = {
    html: "HTML tags",
    table: "a table (now a list)",
    image: "markdown images",
    code: "code formatting",
    rule: "horizontal rules",
    quote: "a block quote",
  };
  const stripped = render.stripped.filter((s) => s !== "h1").map((s) => strippedLabels[s] ?? s);
  if (stripped.length) warnings.push(`Removed markup the site does not show: ${stripped.join(", ")}.`);

  if (keyword && isQuestionKeyword(keyword)) {
    const faqs = section(html, /^(faqs?|frequently asked questions)\b/i);
    const questions = faqs ? (faqs.html.match(/<h3\b/gi) ?? []).length : 0;
    if (!faqs) errors.push('A question keyword needs a "## FAQs" section at the end.');
    else if (questions < 3 || questions > 4) errors.push(`The FAQs need 3-4 ### questions (found ${questions}).`);
  }

  if (isRecipe) {
    const ingredients = section(html, /^ingredients?\b/i);
    const method = section(html, /^(method|instructions|directions|steps|how to make)\b/i);
    if (!ingredients || listItemCount(ingredients.html) < 2) {
      errors.push('A recipe needs a "## Ingredients" heading followed by bullet lists.');
    }
    const ordered = method ? [...method.html.matchAll(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi)].map((m) => m[1]).join("") : "";
    if (!method || listItemCount(ordered) < 2) {
      errors.push('A recipe needs a "## Method" heading followed by a numbered list of steps.');
    }
    const intro = html.slice(0, ingredients?.at ?? html.length);
    const hasTimes = [...intro.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)].some((m) => {
      const text = htmlToText(m[1]);
      return /\b(serves|makes)\b/i.test(text) && /\b(prep|cook)(?:aration|ing)?\s+time\b/i.test(text);
    });
    if (!hasTimes) {
      errors.push('A recipe needs a line before the ingredients like "Serves: 4 | Prep time: 20 minutes | Cook time: 15 minutes".');
    }
  }

  // Links
  if (!render.internalLinks.length) errors.push("Link at least one page of our site from the internal pages list.");
  else if (render.internalLinks.length < 2) warnings.push("Only one internal link (aim for 2-4).");
  if (render.removedLinks.length) {
    errors.push(
      `These links are not allowed (not in the internal pages list, or not a source from the research): ${render.removedLinks
        .slice(0, 8)
        .join(", ")}.`,
    );
  }
  if (isNews && !render.externalLinks.length) errors.push("A news post must link its source.");

  // Photos
  if (render.missingSlots.length) {
    errors.push(`Photo lines without a photo (or used twice): ${render.missingSlots.map((s) => `{{${s}}}`).join(", ")}.`);
  }
  if (render.misplacedSlots) errors.push("Put each {{photo:N}} on a line of its own, between paragraphs.");
  const unplaced = (draft.photoSlotsGiven ?? []).filter((slot) => !render.photoSlots.includes(slot));
  if (unplaced.length) {
    errors.push(`Inline photos without their line in the article: ${unplaced.map((s) => `{{photo:${s}}}`).join(", ")}.`);
  }
  if (!draft.hasCover) warnings.push("No cover photo: the news cards will show the default image.");
  for (const alt of draft.alts ?? []) {
    if (!alt.trim()) warnings.push("A photo has no alt text.");
    else if (alt.length > 120) warnings.push(`Alt text over 120 characters: "${alt.slice(0, 40)}…".`);
  }

  // Title, excerpt, tags
  if (draft.title.length > 55) {
    warnings.push(`Title is ${draft.title.length} characters (aim for 55; the site adds "${TITLE_SUFFIX.trim()}").`);
  }
  const excerptLength = draft.excerpt.trim().length;
  if (excerptLength < 140 || excerptLength > 160) warnings.push(`Excerpt is ${excerptLength} characters (aim for 140-160).`);
  if (draft.tags.length < 5 || draft.tags.length > 10) warnings.push(`${draft.tags.length} tags (aim for 5-10).`);

  // Wording
  const text = htmlToText(html).toLowerCase();
  const hype = HYPE.filter((phrase) => text.includes(phrase));
  if (hype.length) warnings.push(`Hype words to avoid: ${hype.join(", ")}.`);
  const relative = [...htmlToText(html).matchAll(new RegExp(RELATIVE_TIME.source, "gi"))]
    .filter((m) => {
      const around = htmlToText(html).slice(Math.max(0, (m.index ?? 0) - 60), (m.index ?? 0) + 60);
      return !/\b20\d\d\b/.test(around);
    })
    .map((m) => m[0].toLowerCase());
  if (relative.length) warnings.push(`Time words without a date: ${[...new Set(relative)].join(", ")}.`);

  return { errors, warnings, wordCount: words };
}
