/**
 * Read tools of the "Blog & SEO" scope. They never change anything (refresh_trends saves a new
 * trend run, which changes no content).
 */
import type { z } from 'zod';
import supabase from '@/lib/supabase/client';
import { keywordIdeas, keywordMetrics, refreshTrends, searchStockPhotos } from '../../seo-api';
import type { AiToolResultContent, ToolResult } from '../../types';
import { pageLine, searchInternalPages } from '../../../../../../supabase/functions/_shared/blog/internal-pages.ts';
import {
  candidateLine,
  keywordsCompete,
  normalizeKeyword,
  rankBlogCandidates,
  seasonLabel,
  rowSeason,
  trendLine,
  trimTrends,
  type KeywordRow,
  type TrendItem,
} from '../../../../../../supabase/functions/_shared/seo/keywords.ts';
import { hobartDate } from '../../../../../../supabase/functions/_shared/seo/season.ts';
import {
  catalogueLine,
  describeCandidate,
} from '../../../../../../supabase/functions/_shared/seo/stock-photos.ts';
import {
  ToolInputError,
  loadKeywords,
  loadPost,
  loadPosts,
  loadSiteContext,
  postKeyword,
  postStatus,
  stockPreview,
  usedKeywords,
  usedPhotoKeys,
  viewableUrls,
  type PostRow,
} from './data';
import { checkStoredPost, formatReport } from './post-build';
import type {
  checkBlogPostsInput,
  getBlogPostInput,
  getTrendsInput,
  listBlogPostsInput,
  listInternalPagesInput,
  listKeywordsInput,
  refreshTrendsInput,
  researchKeywordsInput,
  searchCataloguePhotosInput,
  searchPhotosInput,
} from './tools';

function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

const day = (iso: string | null) => (iso ? iso.slice(0, 10) : '-');

function postLine(post: PostRow, now = Date.now()): string {
  const keyword = post.primary_keyword || post.generated_keyword;
  return [
    `#${post.id}`,
    post.title,
    postStatus(post, now),
    post.category,
    keyword ? `keyword: ${keyword}` : 'no keyword',
    `published ${day(post.published_at)}`,
    `/news/${post.slug}`,
  ].join(' | ');
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

export async function listBlogPosts(input: z.output<typeof listBlogPostsInput>): Promise<ToolResult> {
  const now = Date.now();
  const query = normalizeKeyword(input.query ?? '');
  const posts = (await loadPosts()).filter(
    (post) =>
      (input.status === 'all' || postStatus(post, now) === input.status) &&
      (!input.category || post.category === input.category) &&
      (!query ||
        normalizeKeyword(
          [post.title, post.primary_keyword, post.generated_keyword, post.excerpt, ...(post.tags ?? [])].join(' '),
        ).includes(query)),
  );
  const page = posts.slice(input.offset, input.offset + input.limit);
  const lines = [`${plural(posts.length, 'post')}${posts.length > page.length ? ` (showing ${page.length} from ${input.offset})` : ''}:`];
  lines.push(...page.map((post) => postLine(post, now)));
  return { content: lines.join('\n'), summary: `Found ${plural(posts.length, 'post')}` };
}

export async function getBlogPost(input: z.output<typeof getBlogPostInput>): Promise<ToolResult> {
  const [post, site, posts] = await Promise.all([
    loadPost(input.id != null ? { id: input.id } : { slug: input.slug }),
    loadSiteContext(),
    loadPosts(),
  ]);
  if (!post) throw new ToolInputError('There is no such post.');
  const generated = (post.reference?.generated ?? {}) as { keyword?: string; type?: string; sources?: Array<{ url: string }> };
  const { report, parsed } = checkStoredPost(post, site, {
    generatedKeyword: generated.keyword,
    generatedType: generated.type,
  });
  const titles = new Map(posts.map((p) => [p.id, p.title]));
  const lines = [
    `#${post.id} ${post.title}`,
    `Status: ${postStatus(post)}${post.published_at ? ` (published_at ${post.published_at})` : ''}`,
    `Address: /news/${post.slug}`,
    `Category: ${post.category}`,
    `Primary keyword: ${post.primary_keyword || generated.keyword || '(none)'}`,
    `Excerpt (${(post.excerpt ?? '').length} characters): ${post.excerpt ?? ''}`,
    `Tags: ${(post.tags ?? []).join(', ') || '(none)'}`,
    `Cover photo: ${post.featured_image_url ? 'yes' : 'none'}`,
    `Wholesale box: ${post.show_wholesale_cta ? 'shown' : 'hidden'}`,
    `Related posts: ${post.related_post_ids.map((id) => `#${id} ${titles.get(id) ?? ''}`.trim()).join('; ') || '(none)'}`,
  ];
  if (generated.sources?.length) lines.push(`Sources when written: ${generated.sources.map((s) => s.url).join(' ')}`);
  if (parsed.images.size) {
    lines.push(
      'Photos in the body:',
      ...[...parsed.images].map(([n, photo]) => `- {{image:${n}}} alt "${photo.alt}"${photo.creditHtml ? ` (${photo.creditHtml.replace(/<[^>]+>/g, '')})` : ''}`),
    );
  }
  lines.push('', 'SEO checks:', formatReport(report), '', 'Body (markdown):', parsed.markdown);
  return { content: lines.join('\n'), summary: `Read "${post.title}"` };
}

export async function checkBlogPosts(input: z.output<typeof checkBlogPostsInput>): Promise<ToolResult> {
  const [posts, site] = await Promise.all([loadPosts(), loadSiteContext()]);
  const now = Date.now();
  const chosen = input.ids?.length
    ? posts.filter((post) => input.ids!.includes(post.id))
    : posts
        .filter((post) => input.status === 'all' || (input.status === 'draft') === (postStatus(post, now) === 'draft'))
        .slice(0, input.limit);
  if (!chosen.length) return { content: 'No posts to check.', summary: 'No posts to check' };

  const { data, error } = await supabase.from('blog_posts').select('id, content').in('id', chosen.map((p) => p.id));
  if (error) throw new Error(error.message);
  const content = new Map(((data ?? []) as Array<{ id: number; content: string }>).map((row) => [Number(row.id), row.content]));

  const lines: string[] = [];
  let failing = 0;
  for (const post of chosen) {
    const { report } = checkStoredPost({ ...post, content: content.get(post.id) ?? '' }, site, {
      generatedKeyword: post.generated_keyword,
      generatedType: post.generated_type,
    });
    if (report.errors.length) failing++;
    lines.push(
      `${postLine(post, now)} | ${report.wordCount} words`,
      ...report.errors.map((e) => `  ERROR ${e}`),
      ...report.warnings.map((w) => `  warn  ${w}`),
    );
  }

  // Posts aiming at the same search (the whole blog, not only the checked ones).
  const overlaps: string[] = [];
  const withKeyword = posts.filter((post) => postKeyword(post));
  for (const post of chosen) {
    const keyword = post.primary_keyword || post.generated_keyword || '';
    if (!keyword) continue;
    for (const other of withKeyword) {
      if (other.id <= post.id && chosen.some((c) => c.id === other.id)) continue;
      if (other.id === post.id) continue;
      const otherKeyword = other.primary_keyword || other.generated_keyword || '';
      if (keywordsCompete(keyword, otherKeyword)) {
        overlaps.push(`#${post.id} "${keyword}" and #${other.id} "${otherKeyword}"`);
      }
    }
  }
  if (overlaps.length) lines.push('', 'Posts competing for the same search (merge, re-aim or link them):', ...overlaps.map((o) => `- ${o}`));
  if (!site.sitemapRead) lines.push('', 'Note: the live sitemap could not be read, so store pages were taken from the keyword list.');
  lines.unshift(`Checked ${plural(chosen.length, 'post')}: ${failing} with errors, ${overlaps.length} keyword overlaps.`);
  return { content: lines.join('\n'), summary: `Checked ${plural(chosen.length, 'post')} (${failing} with errors)` };
}

// ---------------------------------------------------------------------------
// Keywords and trends
// ---------------------------------------------------------------------------

function keywordLine(row: KeywordRow, usedBy?: PostRow): string {
  const season = seasonLabel(rowSeason(row));
  return [
    `id ${row.id}`,
    row.keyword,
    row.language,
    row.priority,
    `${row.keyword_group}/${row.category}`,
    row.target_page,
    row.status !== 'active' ? row.status : '',
    season ? `season ${season}` : '',
    row.avg_monthly_searches != null ? `${row.avg_monthly_searches}/month` : '',
    row.notes,
    usedBy ? `used by post #${usedBy.id}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
}

export async function listKeywords(input: z.output<typeof listKeywordsInput>): Promise<ToolResult> {
  const [rows, posts] = await Promise.all([loadKeywords(), loadPosts()]);
  const used = usedKeywords(posts);
  const query = normalizeKeyword(input.query ?? '');
  const matches = (row: KeywordRow) =>
    (!query || `${row.normalized} ${normalizeKeyword(row.notes)}`.includes(query)) &&
    (!input.priority || row.priority === input.priority) &&
    (!input.category || row.category.toLowerCase() === input.category.toLowerCase()) &&
    (!input.keyword_group || row.keyword_group === input.keyword_group) &&
    (!input.target_page || row.target_page === input.target_page) &&
    (!input.language || row.language === input.language);

  if (input.mode === 'blog') {
    const month = hobartDate().month;
    const ranked = rankBlogCandidates(rows.filter(matches), {
      kind: input.post_type,
      month,
      used: new Set(used.keys()),
      includeOutOfSeason: input.include_out_of_season,
    });
    const shown = ranked.slice(0, input.limit);
    const lines = [
      `${plural(ranked.length, 'unused blog topic')} for ${input.post_type === 'any' ? 'any post' : `${input.post_type} posts`} (month ${month} in Hobart), best first:`,
      ...shown.map((c) => `id ${c.id} | ${candidateLine(c)}${c.needs_research ? ' | NEEDS RESEARCH' : ''}`),
    ];
    return { content: lines.join('\n'), summary: `Found ${plural(ranked.length, 'blog topic')}` };
  }

  const found = rows.filter((row) => matches(row) && (!input.status || row.status === input.status));
  const lines = [
    `${plural(found.length, 'keyword')}${found.length > input.limit ? ` (showing ${input.limit})` : ''}:`,
    ...found.slice(0, input.limit).map((row) => keywordLine(row, used.get(row.normalized))),
  ];
  return { content: lines.join('\n'), summary: `Found ${plural(found.length, 'keyword')}` };
}

type TrendRun = { id: number; created_at: string; origin: string; sources: Record<string, { status?: string; count?: number; message?: string }>; item_count: number };

async function latestTrendRun(): Promise<TrendRun | null> {
  const { data, error } = await supabase
    .from('seo_trend_runs')
    .select('id, created_at, origin, sources, item_count')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return (data as TrendRun | null) ?? null;
}

function sourceStatusLines(sources: TrendRun['sources']): string[] {
  return Object.entries(sources ?? {}).map(
    ([name, s]) => `- ${name}: ${s.status ?? '?'}${s.count != null ? ` (${s.count})` : ''}${s.message ? `: ${s.message}` : ''}`,
  );
}

export async function getTrends(input: z.output<typeof getTrendsInput>): Promise<ToolResult> {
  const run = await latestTrendRun();
  if (!run) return { content: 'No trend run yet. Use refresh_trends to collect one.', summary: 'No trends yet' };
  const { data, error } = await supabase
    .from('seo_trend_items')
    .select('term, source, region, volume, period, growth, growth_year, url, note, date')
    .eq('run_id', run.id)
    .limit(5000);
  if (error) throw new Error(error.message);
  const query = (input.query ?? '').toLowerCase();
  const items = trimTrends((data ?? []) as TrendItem[], input.per_source).filter(
    (item) =>
      (!input.source || item.source === input.source) &&
      (!input.region || (item.region ?? '').toUpperCase() === input.region.toUpperCase()) &&
      (!query || item.term.toLowerCase().includes(query)),
  );
  const ageDays = Math.floor((Date.now() - Date.parse(run.created_at)) / 86_400_000);
  const lines = [
    `Trend run #${run.id} from ${run.created_at.slice(0, 16).replace('T', ' ')} UTC (${ageDays} days ago, ${run.origin}), ${run.item_count} items. Sources:`,
    ...sourceStatusLines(run.sources),
    '',
    'These are what people searched or read, not facts. Skip topics that have nothing to do with food in Hobart (sport, celebrities, news).',
  ];
  const bySource = new Map<string, TrendItem[]>();
  for (const item of items) bySource.set(item.source, [...(bySource.get(item.source) ?? []), item]);
  for (const [source, list] of bySource) lines.push('', `## ${source}`, ...list.map(trendLine));
  return { content: lines.join('\n'), summary: `Read ${plural(items.length, 'trend')}` };
}

export async function runRefreshTrends(input: z.output<typeof refreshTrendsInput>, signal: AbortSignal): Promise<ToolResult> {
  const result = await refreshTrends(input.sources, signal);
  const lines = [
    `Saved trend run #${result.runId} with ${result.itemCount} items. Sources:`,
    ...sourceStatusLines(result.sources as TrendRun['sources']),
    'Read them with get_trends.',
  ];
  return { content: lines.join('\n'), summary: `Collected ${plural(result.itemCount, 'trend')}` };
}

export async function researchKeywords(
  input: z.output<typeof researchKeywordsInput>,
  signal: AbortSignal,
): Promise<ToolResult> {
  const rows = await loadKeywords();
  const known = new Set(rows.map((row) => row.normalized));
  const lines: string[] = [];
  const [metrics, ideas] = await Promise.all([
    input.metrics_for.length
      ? keywordMetrics(input.metrics_for, signal).catch((err: unknown) => err as Error)
      : Promise.resolve(null),
    input.ideas_from.length ? keywordIdeas(input.ideas_from, signal).catch((err: unknown) => err as Error) : Promise.resolve(null),
  ]);
  if (metrics instanceof Error) lines.push(`Search volumes: not available (${metrics.message}).`);
  else if (metrics) {
    lines.push(`Search volumes in ${metrics.location} (Google Ads, average a month over 12 months):`);
    for (const m of metrics.metrics) {
      lines.push(
        [
          `- ${m.keyword}: ${m.volume || '?'}/month`,
          m.variants.length > 1 ? `counts ${m.variants.join(', ')}` : '',
          `competition ${m.competition || '?'}`,
          m.bidLow || m.bidHigh ? `bid ${m.bidLow || '?'}-${m.bidHigh || '?'}` : '',
          known.has(normalizeKeyword(m.keyword)) ? 'in our list' : '',
        ]
          .filter(Boolean)
          .join(' | '),
      );
    }
  }
  if (ideas instanceof Error) lines.push(`Related searches: not available (${ideas.message}).`);
  else if (ideas) {
    if (ideas.adsError) lines.push(`(Google Ads ideas: ${ideas.adsError})`);
    lines.push('Related searches (ads = Google Ads idea with volume; autocomplete = what Google and Bing suggest):');
    for (const idea of ideas.ideas) {
      lines.push(
        `- ${idea.keyword} | ${idea.source}${idea.volume != null ? ` | ${idea.volume}/month` : ''}${
          idea.competition ? ` | ${idea.competition}` : ''
        } | from "${idea.seed}"${known.has(normalizeKeyword(idea.keyword)) ? ' | in our list' : ''}`,
      );
    }
  }
  return { content: lines.join('\n') || 'Nothing found.', summary: 'Researched keywords' };
}

function cleanProductName(name: string): string {
  return name
    .replace(/^\d+\s*x\s*/i, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\b(add-on|combo)\b/gi, '')
    .replace(/&/g, ' and ')
    .replace(/[,/]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function discoverKeywords(): Promise<ToolResult> {
  const [rows, products, stores] = await Promise.all([
    loadKeywords(),
    supabase
      .from('products')
      .select('name, category, product_type')
      .in('product_type', ['alacarte', 'catering'])
      .eq('is_available', true)
      .eq('is_published', true),
    supabase.from('store_locations').select('name, suburb').eq('is_active', true),
  ]);
  if (products.error) throw new Error(products.error.message);
  if (stores.error) throw new Error(stores.error.message);

  const known = rows.map((row) => row.normalized);
  const knownSet = new Set(known);
  const covered = (kw: string) => knownSet.has(kw) || known.some((k) => k.includes(kw));
  const found = new Map<string, string>();
  const propose = (keyword: string, line: string) => {
    const kw = normalizeKeyword(keyword);
    if (kw.length < 4 || covered(kw) || found.has(kw)) return;
    found.set(kw, line.replace('{kw}', kw));
  };
  for (const p of (products.data ?? []) as Array<{ name: string; category: string | null; product_type: string }>) {
    const name = cleanProductName(p.name);
    if (!name) continue;
    if (p.product_type === 'alacarte') propose(name, `{kw} | dish/${p.category ?? 'menu'} | /menu/[item] | menu item: ${p.name}`);
    else propose(name, `{kw} | catering/${p.category ?? 'catering'} | /catering/[item] | catering product: ${p.name}`);
  }
  for (const s of (stores.data ?? []) as Array<{ name: string; suburb: string | null }>) {
    const suburb = (s.suburb ?? '').toLowerCase().trim();
    if (!suburb) continue;
    for (const kw of [`vietnamese restaurant ${suburb}`, `takeaway ${suburb}`, `pho ${suburb}`, `banh mi ${suburb}`]) {
      propose(kw, `{kw} | location/${s.name} | /stores | store: ${s.name}`);
    }
  }
  if (!found.size) {
    return { content: 'Every live menu item, catering product and store suburb is already covered.', summary: 'Nothing new' };
  }
  return {
    content: [
      `${plural(found.size, 'phrase')} not in the keyword list (keyword | group/category | target | from). Propose the ones people would search with add_keywords, usually as P3; product names that nobody searches for are not worth adding:`,
      ...found.values(),
    ].join('\n'),
    summary: `Found ${plural(found.size, 'new phrase')}`,
  };
}

// ---------------------------------------------------------------------------
// Pages and photos
// ---------------------------------------------------------------------------

export async function listInternalPages(input: z.output<typeof listInternalPagesInput>): Promise<ToolResult> {
  const site = await loadSiteContext();
  const pages = input.query
    ? searchInternalPages(site.pages, input.query, input.limit)
    : site.pages.filter((page) => page.kind === 'static' || page.kind === 'store').slice(0, input.limit);
  const lines = [
    `${plural(pages.length, 'page')} (path, then what it is). Link them as [text](/path):`,
    ...pages.map(pageLine),
  ];
  return { content: lines.join('\n'), summary: `Found ${plural(pages.length, 'page')}` };
}

const words = (text: string) => normalizeKeyword(text).split(/[^a-z0-9]+/).filter((w) => w.length > 1);

export async function searchCataloguePhotos(input: z.output<typeof searchCataloguePhotosInput>): Promise<ToolResult> {
  const site = await loadSiteContext();
  const terms = words(input.query).map((w) => w.replace(/s$/, ''));
  const scored = site.catalogue
    .filter((entry) => !input.kind || entry.kind === input.kind)
    .map((entry) => {
      const name = words(entry.name).map((w) => w.replace(/s$/, ''));
      const rest = words(`${entry.category} ${entry.description}`).map((w) => w.replace(/s$/, ''));
      const score = terms.reduce((sum, t) => sum + (name.includes(t) ? 3 : rest.includes(t) ? 1 : 0), 0);
      return { entry, score };
    })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);
  if (!scored.length) return { content: `None of our product photos match "${input.query}".`, summary: 'No matching photos' };

  const top = scored.slice(0, input.limit).map((s) => s.entry);
  const viewable = await viewableUrls(top.map((entry) => entry.thumbUrl));
  const content: Exclude<AiToolResultContent, string> = [
    {
      type: 'text',
      text: `${plural(scored.length, 'matching photo')}; the best ${top.length} (key | what it is | page). Use the key as "catalogue:<id>":`,
    },
  ];
  for (const entry of top) {
    content.push({ type: 'text', text: `catalogue:${catalogueLine(entry)} | ${entry.path}` });
    if (viewable.has(entry.thumbUrl)) content.push({ type: 'image', source: { type: 'url', url: entry.thumbUrl } });
    else content.push({ type: 'text', text: '(the photo could not be loaded)' });
  }
  return { content, summary: `Looked at ${plural(top.length, 'product photo')}` };
}

export async function searchPhotos(input: z.output<typeof searchPhotosInput>, signal: AbortSignal): Promise<ToolResult> {
  const posts = await loadPosts();
  const result = await searchStockPhotos(
    { queries: input.queries, perProvider: input.per_provider, exclude: usedPhotoKeys(posts) },
    signal,
  );
  const lines: string[] = [];
  if (result.skipped.length) lines.push(`Not searched: ${result.skipped.join('; ')}.`);
  if (result.errors.length) lines.push(`Errors: ${result.errors.join('; ')}.`);
  if (!result.candidates.length) {
    return { content: [...lines, 'No photos found. Try other words, or go without.'].join('\n'), summary: 'No photos found' };
  }
  const shown = result.candidates.slice(0, input.show);
  const previews = await Promise.all(shown.map((photo) => stockPreview(photo, signal)));
  const content: Exclude<AiToolResultContent, string> = [
    {
      type: 'text',
      text: [
        ...lines,
        `${plural(result.candidates.length, 'photo')} found; the first ${shown.length} (key | library | size | description). Look at each before choosing: the wrong dish is worse than no photo.`,
      ].join('\n'),
    },
  ];
  shown.forEach((photo, i) => {
    content.push({ type: 'text', text: describeCandidate(photo) });
    const preview = previews[i];
    if (preview) content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: preview } });
    else content.push({ type: 'text', text: '(the preview could not be loaded; do not choose it unseen)' });
  });
  const rest = result.candidates.slice(input.show);
  if (rest.length) content.push({ type: 'text', text: `Not shown:\n${rest.map(describeCandidate).join('\n')}` });
  return { content, summary: `Found ${plural(result.candidates.length, 'stock photo')}` };
}
