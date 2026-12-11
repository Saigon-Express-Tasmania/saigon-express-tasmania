/**
 * The "Blog & SEO" scope: blog posts on the news page, the SEO keyword list and search trends.
 * The writing rules and the brand brief are shared with the command-line generator
 * (scripts/generate-blog-post.mjs), so both write the same way.
 */
import { z } from 'zod';
import supabase from '@/lib/supabase/client';
import brandBrief from '../../../../../../scripts/blog-brand-brief.md?raw';
import writingRules from '../../../../../../scripts/blog-writing-rules.md?raw';
import type { AiScope, ToolContext, ToolResult } from '../../types';
import {
  candidateLine,
  rankBlogCandidates,
} from '../../../../../../supabase/functions/_shared/seo/keywords.ts';
import { hobartDate, hobartDateLabel, seasonNote } from '../../../../../../supabase/functions/_shared/seo/season.ts';
import { ToolInputError, loadKeywords, loadPosts, loadSeoStatus, loadSiteContext, postStatus, usedKeywords } from './data';
import knowledge from './knowledge.md?raw';
import {
  checkBlogPosts,
  discoverKeywords,
  getBlogPost,
  getTrends,
  listBlogPosts,
  listInternalPages,
  listKeywords,
  researchKeywords,
  runRefreshTrends,
  searchCataloguePhotos,
  searchPhotos,
} from './read-tools';
import {
  addKeywordsInput,
  blogToolSpec,
  buildBlogTools,
  checkBlogPostsInput,
  createBlogPostInput,
  discoverKeywordsInput,
  getBlogPostInput,
  getTrendsInput,
  listBlogPostsInput,
  listInternalPagesInput,
  listKeywordsInput,
  refreshTrendsInput,
  researchKeywordsInput,
  searchCataloguePhotosInput,
  searchPhotosInput,
  setBlogPostStatusInput,
  updateBlogPostInput,
  updateKeywordsInput,
} from './tools';
import { addKeywords, createBlogPost, setBlogPostStatus, updateBlogPost, updateKeywords } from './write-tools';

type Runner = (raw: unknown, context: ToolContext) => Promise<ToolResult>;

/** Checks the input with zod before running the tool (inputs stream in and may be cut short). */
function runner<S extends z.ZodType>(
  schema: S,
  run: (input: z.output<S>, context: ToolContext) => Promise<ToolResult>,
): Runner {
  return async (raw, context) => {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return {
        content: `The input does not match the tool's schema:\n${z.prettifyError(parsed.error)}`,
        isError: true,
        summary: 'Invalid input',
      };
    }
    return run(parsed.data, context);
  };
}

const RUNNERS: Record<string, Runner> = {
  list_blog_posts: runner(listBlogPostsInput, (input) => listBlogPosts(input)),
  get_blog_post: runner(getBlogPostInput, (input) => getBlogPost(input)),
  check_blog_posts: runner(checkBlogPostsInput, (input) => checkBlogPosts(input)),
  list_keywords: runner(listKeywordsInput, (input) => listKeywords(input)),
  get_trends: runner(getTrendsInput, (input) => getTrends(input)),
  list_internal_pages: runner(listInternalPagesInput, (input) => listInternalPages(input)),
  search_catalogue_photos: runner(searchCataloguePhotosInput, (input) => searchCataloguePhotos(input)),
  search_photos: runner(searchPhotosInput, (input, context) => searchPhotos(input, context.signal)),
  research_keywords: runner(researchKeywordsInput, (input, context) => researchKeywords(input, context.signal)),
  discover_keywords: runner(discoverKeywordsInput, () => discoverKeywords()),
  refresh_trends: runner(refreshTrendsInput, (input, context) => runRefreshTrends(input, context.signal)),
  create_blog_post: runner(createBlogPostInput, createBlogPost),
  update_blog_post: runner(updateBlogPostInput, updateBlogPost),
  set_blog_post_status: runner(setBlogPostStatusInput, setBlogPostStatus),
  add_keywords: runner(addKeywordsInput, addKeywords),
  update_keywords: runner(updateKeywordsInput, updateKeywords),
};

/** The shared rules file starts with a comment for people editing it. */
const rules = writingRules.replace(/^\s*<!--[\s\S]*?-->\s*/, '').trim();

/** Web searches per step, from Settings (read when the chat starts). */
let webSearchMaxUses = 5;

/** A short, current picture of the blog, the keyword list and the trends. */
async function buildOverview(): Promise<string> {
  const now = new Date();
  const [posts, keywords, seo, site, trendRun] = await Promise.all([
    loadPosts(),
    loadKeywords(),
    loadSeoStatus(),
    loadSiteContext().catch(() => null),
    supabase
      .from('seo_trend_runs')
      .select('id, created_at, sources, item_count')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  webSearchMaxUses = seo.config.webSearchMaxUses;

  const lines: string[] = [
    `# Live overview (loaded ${now.toLocaleString('en-AU', { timeZone: 'Australia/Hobart' })}, Hobart time)`,
    '',
    `Today in Hobart: ${hobartDateLabel(now)}. ${seasonNote(now)}`,
  ];

  // Posts
  const counts = new Map<string, { published: number; draft: number; scheduled: number }>();
  for (const post of posts) {
    const entry = counts.get(post.category) ?? { published: 0, draft: 0, scheduled: 0 };
    entry[postStatus(post, now.getTime())]++;
    counts.set(post.category, entry);
  }
  lines.push('', `## Posts (${posts.length})`, 'category | published | drafts | scheduled');
  for (const [category, c] of [...counts].sort((a, b) => a[0].localeCompare(b[0]))) {
    lines.push(`${category} | ${c.published} | ${c.draft} | ${c.scheduled}`);
  }
  lines.push('', 'Newest 12 (id | title | status | category | keyword | date):');
  for (const post of posts.slice(0, 12)) {
    lines.push(
      `#${post.id} | ${post.title} | ${postStatus(post, now.getTime())} | ${post.category} | ${
        post.primary_keyword || post.generated_keyword || '-'
      } | ${(post.published_at ?? post.created_at).slice(0, 10)}`,
    );
  }

  // Keywords
  const used = new Set(usedKeywords(posts).keys());
  const candidates = rankBlogCandidates(keywords, { kind: 'any', month: hobartDate(now).month, used });
  lines.push(
    '',
    `## Keyword list: ${keywords.length} rows, ${candidates.length} unused blog topics now. The best 12 (id | keyword | priority | category | notes):`,
    ...candidates.slice(0, 12).map((c) => `id ${c.id} | ${candidateLine(c)}`),
  );

  // Trends
  const run = trendRun.data as { id: number; created_at: string; sources: Record<string, { status?: string }>; item_count: number } | null;
  if (run) {
    const days = Math.floor((now.getTime() - Date.parse(run.created_at)) / 86_400_000);
    const ok = Object.entries(run.sources ?? {})
      .map(([name, s]) => `${name} ${s.status ?? '?'}`)
      .join(', ');
    lines.push('', `## Trends: latest run #${run.id}, ${days} days ago, ${run.item_count} items (${ok}).`);
  } else {
    lines.push('', '## Trends: none collected yet.');
  }

  // Setup
  const keyStatus = seo.keys
    ? Object.entries(seo.keys)
        .map(([name, status]) => `${name} ${status.set ? 'set' : 'not set'}`)
        .join(', ')
    : 'unknown (the settings could not be read)';
  lines.push(
    '',
    '## Setup',
    `Photo sources switched on: ${seo.config.photoProviders.join(', ') || 'none'}. Keys: ${keyStatus}.`,
    `Web searches per step: ${webSearchMaxUses}.`,
    site
      ? `Website: ${site.siteUrl} (${site.pages.length} pages to link${site.sitemapRead ? '' : '; the live sitemap could not be read'}; ${site.catalogue.length} product photos).`
      : 'Website pages: could not be loaded.',
  );
  return lines.join('\n');
}

export const blogScope: AiScope = {
  id: 'blog',
  label: 'Blog & SEO',
  description: 'Blog posts on the news page, the SEO keyword list and search trends.',
  examples: [
    'Write the next blog post from our keyword list',
    'Write a Tết recipe post',
    'Refresh the trends and suggest 5 post ideas',
    'Check our published posts for SEO problems',
    'Find new keywords from our menu and stores',
  ],
  get tools() {
    return buildBlogTools(webSearchMaxUses);
  },
  isWriteTool: (name) => blogToolSpec(name)?.write ?? true,
  preparing: 'Reading the blog and keywords…',
  maxSteps: 40,
  async buildSystem() {
    const overview = await buildOverview();
    return [
      {
        type: 'text',
        text: knowledge.replace('{{WRITING_RULES}}', rules).replace('{{BRAND_BRIEF}}', brandBrief.trim()),
        cache_control: { type: 'ephemeral' },
      },
      { type: 'text', text: overview },
    ];
  },
  async runTool(name, input, context) {
    const run = RUNNERS[name];
    if (!run) return { content: `There is no tool named ${name}.`, isError: true, summary: `Unknown tool ${name}` };
    try {
      return await run(input, context);
    } catch (err) {
      if (context.signal.aborted) throw err;
      const message = err instanceof Error ? err.message : String(err);
      return {
        content: err instanceof ToolInputError ? message : `The tool failed: ${message}`,
        isError: true,
        summary: err instanceof ToolInputError ? message : 'Tool failed',
      };
    }
  },
  describeToolCall(name) {
    return blogToolSpec(name)?.label ?? name;
  },
};
