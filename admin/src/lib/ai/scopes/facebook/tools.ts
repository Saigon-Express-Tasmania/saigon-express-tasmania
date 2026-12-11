/**
 * Tools of the "Facebook posts" scope: zod schemas (checked before a tool runs) and the JSON
 * schemas sent to Claude, built from the same zod definitions.
 *
 * There is no publish tool, on purpose: a person publishes from the Facebook posts page.
 *
 * Pure module apart from zod, so tests can load it directly.
 */
import { z } from 'zod';
import { CORNERS, FORMATS, GOALS, MAX_PHOTOS, SHAPES } from './checks';

const summary = z.string().min(3).max(240).describe('One line for the admin: what this proposal is and why.');
const productIds = z.array(z.number().int().positive()).max(MAX_PHOTOS);
const imageWords = z
  .array(z.string().min(1).max(60))
  .max(2)
  .describe('The exact words on the image: a headline, then at most one short line. May be empty.');
const corner = z.enum(CORNERS).describe('The corner where our real logo goes. Keep the dish and the words away from it.');
const shape = z.enum(SHAPES).optional().describe('square (1:1) or portrait (4:5). Default: the setting in Settings → Facebook posts.');
const postRef = z.string().min(1).max(120).describe("The post's id (uuid) or name, such as auto-2026-12-10-pho-for-the-cold.");

// ---------------------------------------------------------------------------
// Read tools
// ---------------------------------------------------------------------------

export const getPlanningContextInput = z.object({
  format: z
    .enum(FORMATS)
    .default('ai')
    .describe('ai: a drawn image. photo: one real menu photo with a headline band. photos: 2 to 5 menu photos. link: a link card, no image.'),
  goal: z.enum([...GOALS, 'auto']).default('auto').describe('What the posts ask people to do. auto: choose per post.'),
  count: z.number().int().min(1).max(5).default(1).describe('How many posts the admin wants.'),
  shape,
  request: z
    .string()
    .max(1000)
    .default('')
    .describe("The admin's own request, in their words, if they asked for something specific. Empty: plan from trends."),
  store: z.string().max(120).default('').describe("A store's name or suburb, if the posts are for one store only."),
  promotions: z.boolean().default(false).describe('Include the live promotions from the website. Only when the admin asks to mention an offer.'),
});

export const researchWebInput = z.object({
  refresh: z.boolean().default(false).describe("Search again even though today's research exists. Costs money again."),
});

export const viewPicturesInput = z.object({
  seed_ids: z.array(z.string().regex(/^[0-9a-f]{10}$/)).max(8).default([]).describe('IDs from <dish_pictures> or <style_pictures>.'),
  product_ids: z.array(z.number().int().positive()).max(8).default([]).describe('Menu ids whose photos to look at.'),
});

export const listPostsInput = z.object({
  status: z
    .array(z.enum(['draft', 'publishing', 'scheduled', 'published', 'rejected', 'failed', 'unknown', 'deleted']))
    .max(8)
    .default([])
    .describe('Only posts with these statuses. Empty: all.'),
  limit: z.number().int().min(1).max(100).default(30),
});

export const getPostInput = z.object({
  post: postRef,
  include_images: z.boolean().default(false).describe('Look at its images too.'),
});

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

export const drawPostImageInput = z.object({
  topic: z.string().min(2).max(80).describe('The post subject in 2 to 5 words.'),
  image_brief: z
    .string()
    .min(40)
    .max(1500)
    .describe(
      'For the image model, 60 to 120 words: the dish and its visible ingredients, setting, angle, light, background, and where the words go. Do not mention our logo or a space for it.',
    ),
  image_words: imageWords,
  logo_corner: corner,
  shape,
  product_ids: productIds.default([]).describe('Menu ids of the dishes shown, the main one first. Their menu photos guide the drawing.'),
  dish_pictures: z.array(z.string().regex(/^[0-9a-f]{10}$/)).max(3).default([]).describe('IDs from <dish_pictures> that show this very dish.'),
  style_pictures: z.array(z.string().regex(/^[0-9a-f]{10}$/)).max(2).default([]).describe('IDs from <style_pictures> whose design suits the idea.'),
  redraw_of: z
    .string()
    .regex(/^img-\d+$/)
    .optional()
    .describe('The image this replaces, when the check found problems. Its problems are sent to the image model. At most 3 tries per image.'),
});

export const composePhotoImageInput = z.object({
  topic: z.string().min(2).max(80),
  format: z.enum(['photo', 'photos']).describe('photo: one menu photo. photos: 2 to 5, in the order of product_ids.'),
  product_ids: productIds.min(1).describe('Menu ids with a photo, the main one first.'),
  image_words: imageWords.describe('The words in the red band on the first photo. Keep them short.'),
  logo_corner: corner,
  shape,
  caption: z.string().max(3000).default('').describe("The post's text, or at least its first line, so the check can tell whether the words suit it."),
});

// ---------------------------------------------------------------------------
// Write tools
// ---------------------------------------------------------------------------

export const savePostDraftInput = z.object({
  topic: z.string().min(2).max(80).describe('The subject in 2 to 5 plain English words. Also names the post.'),
  trend: z.string().max(200).describe('The trend, search, event or season it uses. If none, what else it is built on.'),
  trend_source: z.string().max(300).default('').describe('Where that comes from: the list name, or the page address from the research.'),
  why: z.string().max(500).describe('For the owner: why this, why now. One or two sentences.'),
  format: z.enum(FORMATS),
  goal: z.enum(GOALS),
  store: z.string().max(120).default('').describe("The store's name when the post is for one store."),
  product_ids: z.array(z.number().int().positive()).max(10).default([]),
  link: z.string().max(500).default('').describe('The one address the post sends people to. Empty for an engage post. For link posts, the page shown as a card.'),
  caption: z.string().min(1).max(5000).describe('The complete text of the post, hashtags included.'),
  alt_openings: z.array(z.string().max(120)).max(2).default([]).describe('Two other first lines the owner could use instead, each under 80 characters.'),
  suggested_time: z.string().max(16).default('').describe('When to post it, Hobart time, YYYY-MM-DD HH:MM, between 1 hour and 7 days from now.'),
  image_words: z.array(z.string().max(60)).max(2).default([]),
  image_brief: z.string().max(1500).default(''),
  dish_pictures: z.array(z.string()).max(3).default([]),
  style_pictures: z.array(z.string()).max(2).default([]),
  image_ids: z
    .array(z.string().regex(/^img-\d+$/))
    .max(MAX_PHOTOS)
    .default([])
    .describe('Images from draw_post_image or compose_photo_image, in order. None for a link post.'),
  summary,
});

export const updatePostDraftInput = z.object({
  post: postRef,
  caption: z.string().min(1).max(5000).optional(),
  link: z.string().max(500).optional(),
  goal: z.enum(GOALS).optional(),
  alt_openings: z.array(z.string().max(120)).max(2).optional(),
  suggested_time: z.string().max(16).optional(),
  image_ids: z.array(z.string().regex(/^img-\d+$/)).max(MAX_PHOTOS).optional().describe('New images, replacing all of them.'),
  summary,
});

export const rejectPostDraftInput = z.object({
  post: postRef,
  reason: z.string().min(3).max(500).describe("The owner's reason, in their words. The next posts avoid it."),
  summary,
});

type ToolSpec = {
  name: string;
  description: string;
  schema: z.ZodType;
  /** Write tools, and paid ones, run one at a time. */
  write: boolean;
  /** Shown in the chat while the tool runs. */
  label: string;
};

export const FACEBOOK_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'get_planning_context',
    description:
      "Everything the planner needs, in one text: today's date and season, search trends, today's web research, the menu with sales, stores, the pages posts may link to, picture lists (format ai), the owner's edits, subjects already used, and the task for the chosen format and goal. Free. Collects fresh trends first when they are more than a day old.",
    schema: getPlanningContextInput,
    write: false,
    label: 'Gathering trends, menu and pictures',
  },
  {
    name: 'research_web',
    description:
      "Today's web research: the Hobart forecast, food trends on TikTok and Instagram, local events, holidays and food days. Kept for the day, so it is free after the first time. The first run costs about $0.10 to $0.40 (Claude with web search).",
    schema: researchWebInput,
    write: true,
    label: 'Searching the web for trends and events',
  },
  {
    name: 'view_pictures',
    description: 'Look at seed pictures (old posters and photos) or menu photos, up to 8.',
    schema: viewPicturesInput,
    write: false,
    label: 'Looking at pictures',
  },
  {
    name: 'list_posts',
    description: 'Posts in the database, newest first: drafts, scheduled, published (with reactions when known), rejected with reasons.',
    schema: listPostsInput,
    write: false,
    label: 'Listing posts',
  },
  {
    name: 'get_post',
    description: 'One post in full: text, link, images, status, how it was made, warnings.',
    schema: getPostInput,
    write: false,
    label: 'Reading a post',
  },
  {
    name: 'draw_post_image',
    description:
      'Draw a post image with the image model, guided by the dishes\' menu photos and the old pictures picked, add our real logo, label it as AI-made, then have Claude check it against the dish photos. Returns an image id, the problems found and remarks. If there are problems, call it again with redraw_of and a better brief (at most 3 tries). Costs about $0.15 to $0.20 per try.',
    schema: drawPostImageInput,
    write: true,
    label: 'Drawing the image',
  },
  {
    name: 'compose_photo_image',
    description:
      'Make the post images from real menu photos: cut to the shape, the words in a red band on the first, our logo on each, then a check by Claude. Returns image ids. Costs a few cents for the check.',
    schema: composePhotoImageInput,
    write: true,
    label: 'Making the image from menu photos',
  },
  {
    name: 'save_post_draft',
    description:
      'Propose saving a finished post as a draft on the Facebook posts page, where a person reviews and publishes it. Runs every check (offers, prices, phone numbers, times, links, length, hashtags, the call to action), fixes the link to a page of our website, and returns the warnings so you can fix real ones with update_post_draft. Never publishes.',
    schema: savePostDraftInput,
    write: true,
    label: 'Saving the draft',
  },
  {
    name: 'update_post_draft',
    description: 'Propose changes to a draft (text, link, goal, other first lines, images). The checks run again.',
    schema: updatePostDraftInput,
    write: true,
    label: 'Changing the draft',
  },
  {
    name: 'reject_post_draft',
    description: "Propose rejecting a draft with the owner's reason. Later posts avoid what the reason says.",
    schema: rejectPostDraftInput,
    write: true,
    label: 'Rejecting the draft',
  },
];

function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export function buildFacebookTools() {
  return FACEBOOK_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    input_schema: inputSchema(spec.schema) as { type: 'object'; [key: string]: unknown },
    eager_input_streaming: true,
  }));
}

export function facebookToolSpec(name: string): ToolSpec | undefined {
  return FACEBOOK_TOOL_SPECS.find((spec) => spec.name === name);
}
