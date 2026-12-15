/**
 * Tools of the "Blog & SEO" scope: zod schemas (checked before a tool runs) and the definitions
 * sent to Claude, built from the same zod definitions so they cannot drift apart. Web search and
 * web fetch are Anthropic's server tools: they run on Anthropic's side, not here.
 *
 * Pure module apart from zod, so tests can load it directly.
 */
import { z } from 'zod';
import { BLOG_CATEGORIES, POST_TYPES } from '../../../../../../supabase/functions/_shared/blog/checks.ts';
import { KEYWORD_STATUSES, PRIORITIES } from '../../../../../../supabase/functions/_shared/seo/keywords.ts';
import type { AiTool } from '../../types';

const id = z.number().int().positive();
const summary = z
  .string()
  .min(3)
  .max(240)
  .describe('One line for the admin: what this proposal does and why.');
const photoKey = z
  .string()
  .min(3)
  .max(120)
  .describe('A candidate key from search_photos or search_catalogue_photos, e.g. "pexels:123" or "catalogue:390012".');
const alt = z.string().min(5).max(120).describe('What the photo shows, for screen readers and Google Images.');
const category = z.enum(BLOG_CATEGORIES);
const month = z.number().int().min(1).max(12);
const tags = z.array(z.string().min(1).max(40)).max(12);
const source = z.object({
  url: z.string().url().max(500),
  title: z.string().max(200).default(''),
});

const coverPhoto = z.object({ photo: photoKey, alt });
const inlinePhoto = z.object({
  slot: z.number().int().min(1).max(9).describe('The N of the {{photo:N}} line in the body where it goes.'),
  photo: photoKey,
  alt,
});

// ---------------------------------------------------------------------------
// Read tools
// ---------------------------------------------------------------------------

export const listBlogPostsInput = z.object({
  status: z.enum(['all', 'published', 'draft', 'scheduled']).default('all'),
  category: category.optional(),
  query: z.string().max(100).optional().describe('Text to find in the title, keyword, excerpt or tags.'),
  limit: z.number().int().min(1).max(100).default(40),
  offset: z.number().int().min(0).default(0),
});

export const getBlogPostInput = z
  .object({ id: id.optional(), slug: z.string().max(200).optional() })
  .refine((v) => v.id != null || !!v.slug, 'Give the post id or its slug.');

export const checkBlogPostsInput = z.object({
  ids: z.array(id).max(60).optional().describe('These posts only. Default: the newest posts with the status below.'),
  status: z.enum(['all', 'published', 'draft']).default('published'),
  limit: z.number().int().min(1).max(60).default(30),
});

export const listKeywordsInput = z.object({
  mode: z
    .enum(['blog', 'all'])
    .default('blog')
    .describe('"blog": unused blog topics ranked for the next post (in season first). "all": every keyword matching the filters.'),
  post_type: z.enum(['seo', 'recipe', 'any']).default('any').describe('blog mode: "recipe" only recipe topics, "seo" all but recipes.'),
  include_out_of_season: z.boolean().default(false),
  query: z.string().max(100).optional(),
  priority: z.enum(PRIORITIES).optional(),
  category: z.string().max(80).optional(),
  keyword_group: z.string().max(40).optional(),
  target_page: z.string().max(200).optional(),
  status: z.enum(KEYWORD_STATUSES).optional().describe('all mode only (blog mode lists active keywords).'),
  language: z.enum(['en', 'vi']).optional(),
  limit: z.number().int().min(1).max(200).default(40),
});

export const getTrendsInput = z.object({
  source: z.string().max(40).optional().describe('Only this source, e.g. "google_ads", "google_suggest", "wikipedia".'),
  region: z.string().max(10).optional().describe('e.g. "TAS", "AU".'),
  query: z.string().max(100).optional().describe('Only terms containing this text.'),
  per_source: z.number().int().min(1).max(60).default(15),
});

export const listInternalPagesInput = z.object({
  query: z.string().max(100).optional().describe('Words to find in the page labels and paths. Leave out for the main pages.'),
  limit: z.number().int().min(1).max(100).default(40),
});

export const searchCataloguePhotosInput = z.object({
  query: z.string().min(2).max(100).describe('The dish or product, e.g. "pho", "rice paper rolls", "banh mi".'),
  kind: z.enum(['menu', 'catering', 'wholesale']).optional(),
  limit: z.number().int().min(1).max(8).default(6).describe('How many photos to look at.'),
});

export const searchPhotosInput = z.object({
  queries: z
    .array(z.string().min(2).max(80))
    .min(1)
    .max(3)
    .describe('1-3 short searches in English for what the photo should show, e.g. "pho bowl herbs".'),
  per_provider: z.number().int().min(1).max(6).default(3),
  show: z.number().int().min(1).max(12).default(8).describe('How many of the results to look at.'),
});

export const researchKeywordsInput = z
  .object({
    metrics_for: z
      .array(z.string().min(2).max(80))
      .max(50)
      .default([])
      .describe('Keywords to get Google Ads search volumes for (only when Google Ads is set up).'),
    ideas_from: z
      .array(z.string().min(2).max(80))
      .max(10)
      .default([])
      .describe('Seed phrases for related searches (Google Ads ideas when set up, and Google and Bing suggestions).'),
  })
  .refine((v) => v.metrics_for.length + v.ideas_from.length > 0, 'Give metrics_for or ideas_from.');

export const discoverKeywordsInput = z.object({});

export const refreshTrendsInput = z.object({
  sources: z
    .array(z.string().max(40))
    .max(12)
    .optional()
    .describe('Only these sources. Leave out to run every source switched on in Settings.'),
});

// ---------------------------------------------------------------------------
// Write tools
// ---------------------------------------------------------------------------

export const createBlogPostInput = z.object({
  summary,
  post_type: z
    .enum(POST_TYPES)
    .describe('"recipe" (needs the Serves/Prep/Cook line, ## Ingredients and ## Method), "news" (needs a source), "guide" or "seo".'),
  keyword_id: id.optional().describe('The seo_keywords row this post targets, if it came from the list.'),
  primary_keyword: z.string().min(2).max(80),
  secondary_keywords: z.array(z.string().min(2).max(80)).max(8).default([]),
  title: z.string().min(10).max(90),
  excerpt: z.string().min(60).max(200),
  category,
  tags,
  cover: coverPhoto.nullable().describe('The cover photo, or null for none.'),
  inline_photos: z.array(inlinePhoto).max(2).default([]),
  content_markdown: z
    .string()
    .min(800)
    .max(30000)
    .describe('The article body in the markdown format of the writing rules (no title, ## and ### headings, {{photo:N}} lines).'),
  related_post_ids: z.array(id).max(3).default([]).describe('0-3 published posts that are genuinely related.'),
  sources: z
    .array(source)
    .max(20)
    .default([])
    .describe('Pages this chat searched or fetched that the post relies on. The only other sites it may link.'),
  show_wholesale_cta: z.boolean().default(false).describe('Show the wholesale box under the post (for posts about our wholesale range).'),
});

export const updateBlogPostInput = z.object({
  summary,
  id,
  set: z
    .object({
      title: z.string().min(10).max(90).optional(),
      excerpt: z.string().min(60).max(200).optional(),
      category: category.optional(),
      tags: tags.optional(),
      primary_keyword: z.string().min(2).max(80).optional(),
      slug: z
        .string()
        .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
        .max(90)
        .optional()
        .describe('Drafts only: a published post keeps its address.'),
      show_wholesale_cta: z.boolean().optional(),
      content_markdown: z
        .string()
        .min(800)
        .max(30000)
        .optional()
        .describe('The whole new body (from get_blog_post, edited). Keep each {{image:N}} line to keep that photo; add {{photo:N}} lines for new photos.'),
      cover: coverPhoto.nullable().optional().describe('A new cover photo, or null to remove it. Leave out to keep it.'),
      inline_photos: z.array(inlinePhoto).max(2).optional().describe('New photos for the {{photo:N}} lines of content_markdown.'),
      related_post_ids: z.array(id).max(3).optional().describe('Replaces the related posts.'),
      sources: z.array(source).max(20).optional().describe('Pages from this chat that new facts or links come from.'),
      post_type: z.enum(POST_TYPES).optional().describe('For the checks; defaults from the category.'),
    })
    .describe('Only the fields to change.'),
});

export const setBlogPostStatusInput = z.object({
  summary,
  id,
  action: z.enum(['publish', 'unpublish', 'schedule']),
  publish_at: z
    .string()
    .max(40)
    .optional()
    .describe('schedule: when it goes live, ISO 8601 with the Hobart offset, e.g. "2026-12-18T07:00:00+11:00".'),
});

const keywordFields = {
  keyword_group: z.string().min(2).max(40).describe('e.g. dish, cuisine, catering, location, blog, brand.'),
  category: z.string().min(2).max(80),
  priority: z.enum(PRIORITIES),
  target_page: z.string().min(1).max(200).describe('The page meant to rank: "/news" for blog topics, "/menu/[item]", "/stores/<slug>", …'),
  notes: z.string().max(300).default('').describe('Include "season Dec-Jan" for seasonal topics and "research" when a post needs fresh facts.'),
  season_start: month.nullable().optional(),
  season_end: month.nullable().optional(),
};

export const addKeywordsInput = z.object({
  summary,
  keywords: z
    .array(
      z.object({
        keyword: z.string().min(2).max(80),
        language: z.enum(['en', 'vi']).default('en'),
        ...keywordFields,
      }),
    )
    .min(1)
    .max(30),
});

export const updateKeywordsInput = z.object({
  summary,
  changes: z
    .array(
      z.object({
        id,
        set: z
          .object({
            keyword: z.string().min(2).max(80).optional(),
            keyword_group: keywordFields.keyword_group.optional(),
            category: keywordFields.category.optional(),
            priority: keywordFields.priority.optional(),
            target_page: keywordFields.target_page.optional(),
            notes: z.string().max(300).optional(),
            season_start: month.nullable().optional(),
            season_end: month.nullable().optional(),
            status: z.enum(KEYWORD_STATUSES).optional().describe('"retired" instead of deleting.'),
          })
          .describe('Only the fields to change.'),
      }),
    )
    .min(1)
    .max(30),
});

// ---------------------------------------------------------------------------
// Definitions sent to Claude
// ---------------------------------------------------------------------------

export type ToolSpec = {
  name: string;
  description: string;
  schema: z.ZodType;
  /** Write tools (and refresh_trends) run one at a time; read tools run together. */
  write: boolean;
  /** Shown in the chat while the tool runs. */
  label: string;
};

export const BLOG_TOOL_SPECS: ToolSpec[] = [
  {
    name: 'list_blog_posts',
    description:
      'List blog posts (id, title, status, category, primary keyword, dates), newest first, with the total count. Use it to see what exists before writing, and to pick related posts.',
    schema: listBlogPostsInput,
    write: false,
    label: 'Listing blog posts',
  },
  {
    name: 'get_blog_post',
    description:
      'One post in full: its fields, its body as editable markdown (existing photos as {{image:N}} lines), its related posts and its SEO check report.',
    schema: getBlogPostInput,
    write: false,
    label: 'Reading a post',
  },
  {
    name: 'check_blog_posts',
    description:
      'SEO audit of many posts at once: the checks of each post (keyword placement, length, links, recipe format), internal links to pages that do not exist, and posts that compete for the same keyword.',
    schema: checkBlogPostsInput,
    write: false,
    label: 'Checking posts',
  },
  {
    name: 'list_keywords',
    description:
      'The SEO keyword list. Blog mode ranks the unused blog topics for the next post (in season first, then priority, then search volume) and shows each row id. All mode lists keywords matching filters, with the post that uses each.',
    schema: listKeywordsInput,
    write: false,
    label: 'Reading keywords',
  },
  {
    name: 'get_trends',
    description:
      'What people search now, from the latest trend run (Google Ads, Search Console, Google Trends, Google and Bing suggestions, Wikipedia, YouTube, Pinterest), with each source\'s status. Signals, not facts.',
    schema: getTrendsInput,
    write: false,
    label: 'Reading trends',
  },
  {
    name: 'list_internal_pages',
    description:
      'Pages of our website a post may link: menu items, catering items, store pages, menu categories, other posts and main pages. A post may only link paths from this list.',
    schema: listInternalPagesInput,
    write: false,
    label: 'Finding pages to link',
  },
  {
    name: 'search_catalogue_photos',
    description:
      'Find our own product photos (menu items, catering packs, wholesale products) and look at them. Prefer one when it shows the dish the post or section is about.',
    schema: searchCataloguePhotosInput,
    write: false,
    label: 'Looking at our photos',
  },
  {
    name: 'search_photos',
    description:
      'Search the stock photo libraries switched on in Settings (Pexels, Unsplash, Pixabay, Openverse, Wikimedia Commons) and look at the results. Photos used by other posts are left out.',
    schema: searchPhotosInput,
    write: false,
    label: 'Searching stock photos',
  },
  {
    name: 'research_keywords',
    description:
      'Search volumes for keywords (Google Ads, when set up) and related searches people make (Google Ads ideas, Google and Bing suggestions), marked when already in our list.',
    schema: researchKeywordsInput,
    write: false,
    label: 'Researching keywords',
  },
  {
    name: 'discover_keywords',
    description:
      'Phrases from our live menu items, catering products and store suburbs that the keyword list does not cover yet. Propose the useful ones with add_keywords.',
    schema: discoverKeywordsInput,
    write: false,
    label: 'Looking for new keywords',
  },
  {
    name: 'refresh_trends',
    description:
      'Collect fresh trends from the sources now (takes up to a minute, free) and save them as a new run. Only when the admin asks, or the latest run is over a week old.',
    schema: refreshTrendsInput,
    write: true,
    label: 'Collecting trends',
  },
  {
    name: 'create_blog_post',
    description:
      'Propose a new post as a draft. Code checks it first (keyword placement, length, links, sources, photos, recipe format): if a check fails, nothing is proposed and the errors come back to fix. The draft is never published by this tool.',
    schema: createBlogPostInput,
    write: true,
    label: 'Checking the draft',
  },
  {
    name: 'update_blog_post',
    description:
      'Propose changes to an existing post: fields, the body (edit the markdown from get_blog_post), the cover, new photos, related posts or the primary keyword. Checked like a new post; problems the post already had are reported, not blocking.',
    schema: updateBlogPostInput,
    write: true,
    label: 'Preparing post changes',
  },
  {
    name: 'set_blog_post_status',
    description:
      'Propose publishing, scheduling or unpublishing a post. Never applied automatically: the admin always applies it. Only when the admin asks.',
    schema: setBlogPostStatusInput,
    write: true,
    label: 'Preparing the status change',
  },
  {
    name: 'add_keywords',
    description: 'Propose new rows for the SEO keyword list (up to 30). Rows already in the list are skipped.',
    schema: addKeywordsInput,
    write: true,
    label: 'Preparing new keywords',
  },
  {
    name: 'update_keywords',
    description: 'Propose changes to keyword rows (up to 30): priority, notes, season, target page, or status ("retired" instead of deleting).',
    schema: updateKeywordsInput,
    write: true,
    label: 'Preparing keyword changes',
  },
];

function inputSchema(schema: z.ZodType): Record<string, unknown> {
  const json = z.toJSONSchema(schema, { io: 'input' }) as Record<string, unknown>;
  delete json.$schema;
  return json;
}

export const SERVER_TOOL_NAMES = ['web_search', 'web_fetch'] as const;

/** Client tools, then the web search and fetch server tools. */
export function buildBlogTools(webSearchMaxUses = 5): AiTool[] {
  const client = BLOG_TOOL_SPECS.map((spec) => ({
    name: spec.name,
    description: spec.description,
    input_schema: inputSchema(spec.schema) as { type: 'object'; [key: string]: unknown },
    // Streamed requests: inputs arrive as they are written. Each input is checked with zod
    // before the tool runs, which this setting requires.
    eager_input_streaming: true,
  }));
  const uses = Math.min(10, Math.max(1, Math.round(webSearchMaxUses) || 5));
  return [
    ...client,
    // admin-ai sets the rest (Hobart location, fetch size, citations); they are never streamed eagerly.
    { type: 'web_search_20260318', name: 'web_search', max_uses: uses },
    { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: uses },
  ] as AiTool[];
}

export function blogToolSpec(name: string): ToolSpec | undefined {
  return BLOG_TOOL_SPECS.find((spec) => spec.name === name);
}
