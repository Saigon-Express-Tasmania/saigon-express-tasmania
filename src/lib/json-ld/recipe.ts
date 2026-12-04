import type { BlogPost } from "@/types";
import { articleImages, blogPostUrl, htmlToText } from "./article";
import { publisherNode } from "./shared";

/**
 * schema.org `Recipe` for a recipe post, read from its HTML: the "Serves / Prep
 * time / Cook time" line before the ingredients, the lists under an
 * "Ingredients" heading and the numbered steps under "Method". This is the
 * layout scripts/generate-blog-post.mjs writes and that recipe posts written by
 * hand can follow. Returns null for any other post.
 */
export function buildRecipeNode(post: BlogPost & { tags?: string[]; content?: string }) {
  const html = post.content ?? "";
  const ingredientsSection = sectionAfterHeading(html, /^ingredients?\b/i);
  const methodSection = sectionAfterHeading(html, /^(method|instructions|directions|steps|how to make)\b/i);
  if (!ingredientsSection || !methodSection) return null;

  const ingredients = listItems(ingredientsSection.html).map(htmlToText).filter(Boolean);
  // Numbered lists are the steps; a bullet list in the section is usually tips.
  const orderedHtml = [...methodSection.html.matchAll(/<ol\b[^>]*>([\s\S]*?)<\/ol>/gi)].map((m) => m[1]).join("");
  const steps = listItems(orderedHtml || methodSection.html)
    .map((item) => {
      const text = htmlToText(item);
      const lead = item.match(/^\s*<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/i);
      const name = lead ? htmlToText(lead[2]).replace(/[.:]\s*$/, "") : "";
      return text ? { "@type": "HowToStep", ...(name && name !== text ? { name } : {}), text } : null;
    })
    .filter((step) => step !== null);
  if (ingredients.length < 2 || steps.length < 2) return null;

  // The paragraph before the ingredients that reads like
  // "Serves: 4 (makes 12 rolls) | Prep time: 40 minutes | Cook time: 10 minutes".
  const intro =
    [...html.slice(0, ingredientsSection.headingStart).matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((m) => htmlToText(m[1]))
      .filter((text) => /\b(prep(aration)?|cook(ing)?|total)\s+time\b|^(serves|makes)\b/i.test(text))
      .pop() ?? "";
  const servesText = labelled(intro, /(?:serves|servings|makes|yield)/);
  const prepTime = parseDuration(labelled(intro, /prep(?:aration)?\s+time/));
  const cookTime = parseDuration(labelled(intro, /cook(?:ing)?\s+time/));
  const totalTime =
    parseDuration(labelled(intro, /total\s+time/)) ?? sumDurations(prepTime, cookTime);
  const servings = servesText?.match(/^\d+/)?.[0];

  const url = blogPostUrl(post.slug);
  const images = articleImages(post.featuredImageUrl);
  const description = post.excerpt?.trim();
  const isVietnamese = /vietnam/i.test(`${post.title} ${(post.tags ?? []).join(" ")}`);

  return {
    "@type": "Recipe",
    "@id": `${url}#recipe`,
    name: post.title,
    url,
    mainEntityOfPage: url,
    inLanguage: "en-AU",
    ...(description ? { description } : {}),
    ...(images.length ? { image: images } : {}),
    ...(post.publishedAt ? { datePublished: post.publishedAt } : {}),
    author: publisherNode(),
    ...(post.tags?.length ? { keywords: post.tags.join(", ") } : {}),
    ...(isVietnamese ? { recipeCuisine: "Vietnamese" } : {}),
    ...(servesText
      ? { recipeYield: servings && servings !== servesText ? [servings, servesText] : servesText }
      : {}),
    ...(prepTime ? { prepTime } : {}),
    ...(cookTime ? { cookTime } : {}),
    ...(totalTime ? { totalTime } : {}),
    recipeIngredient: ingredients,
    recipeInstructions: steps,
  };
}

/** The HTML after the first <h2> whose text matches, up to the next <h2>. */
function sectionAfterHeading(html: string, heading: RegExp) {
  const headings = [...html.matchAll(/<h2\b[^>]*>([\s\S]*?)<\/h2>/gi)];
  const index = headings.findIndex((m) => heading.test(htmlToText(m[1])));
  if (index === -1) return null;
  const match = headings[index];
  const start = (match.index ?? 0) + match[0].length;
  const end = headings[index + 1]?.index ?? html.length;
  return { headingStart: match.index ?? 0, html: html.slice(start, end) };
}

function listItems(html: string): string[] {
  return [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((m) => m[1]);
}

/** The value after "Label:" in a "A: x | B: y" line, up to the next "|". */
function labelled(text: string, label: RegExp): string | undefined {
  const match = text.match(new RegExp(`\\b${label.source}\\s*:?\\s*([^|]+)`, "i"));
  const value = match?.[1]?.trim();
  return value ? value.slice(0, 80) : undefined;
}

const FRACTIONS: Record<string, number> = { "½": 0.5, "¼": 0.25, "¾": 0.75 };

/** "1 hour 10 minutes" → "PT1H10M"; "40 minutes (longer if…)" → "PT40M". The first duration only. */
function parseDuration(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const match = text
    .toLowerCase()
    .match(/^(?:about|around|approx\.?)?\s*(?:(\d+(?:\.\d+)?)?\s*([½¼¾])?\s*(?:hours?|hrs?)\b)?[\s,]*(?:and\s+)?(?:(\d+)\s*(?:minutes?|mins?)\b)?/);
  if (!match) return undefined;
  const hours = (match[1] ? Number(match[1]) : 0) + (FRACTIONS[match[2] ?? ""] ?? 0);
  const minutes = (match[3] ? Number(match[3]) : 0) + Math.round((hours % 1) * 60);
  const wholeHours = Math.floor(hours);
  if (!wholeHours && !minutes) return undefined;
  return `PT${wholeHours ? `${wholeHours}H` : ""}${minutes ? `${minutes}M` : ""}`;
}

function sumDurations(...durations: (string | undefined)[]): string | undefined {
  if (durations.some((d) => !d)) return undefined;
  const total = durations.reduce((sum, d) => {
    const m = d!.match(/^PT(?:(\d+)H)?(?:(\d+)M)?$/);
    return sum + Number(m?.[1] ?? 0) * 60 + Number(m?.[2] ?? 0);
  }, 0);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `PT${h ? `${h}H` : ""}${m ? `${m}M` : ""}`;
}
