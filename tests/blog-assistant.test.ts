/**
 * Blog posts written by the admin AI assistant's Blog scope and by `npm run blog:generate`, without
 * any model, database or network: markdown → article HTML, the code checks, keywords and seasons,
 * the stock photo parsers (with a fake fetch), the Blog scope's tool definitions and the sources a
 * chat may cite.
 *
 * Run with `npm run test:ai`. Only pure modules are imported (no "@/" imports, which point at the
 * website here).
 */
import { describe, expect, it } from 'vitest';

import {
  cleanTags,
  cutExcerpt,
  normaliseLink,
  renderArticle,
  seoSlug,
  uniqueSlug,
  wordCount,
  type ArticlePhoto,
} from '../supabase/functions/_shared/blog/article.ts';
import { checkArticle, keywordInText, type ArticleDraft } from '../supabase/functions/_shared/blog/checks.ts';
import { buildInternalPages, internalPathSet, relevantPages } from '../supabase/functions/_shared/blog/internal-pages.ts';
import { parseSeoConfig, seoSetupFrom, DEFAULT_SEO_CONFIG } from '../supabase/functions/_shared/seo/config.ts';
import {
  inSeason,
  keywordOverlap,
  keywordsCompete,
  normalizeKeyword,
  parseSeason,
  rankBlogCandidates,
  trendSeeds,
  trimTrends,
  type KeywordRow,
  type TrendItem,
} from '../supabase/functions/_shared/seo/keywords.ts';
import { easterSunday, hobartDate, LUNAR_NEW_YEAR, seasonNote, upcomingOccasions } from '../supabase/functions/_shared/seo/season.ts';
import { sitemapPaths } from '../supabase/functions/_shared/seo/sitemap.ts';
import {
  describeCandidate,
  lookupPhoto,
  parsePhotoKey,
  photoCreditHtml,
  searchPhotos,
  type GetJson,
} from '../supabase/functions/_shared/seo/stock-photos.ts';
import { collectSourceUrls } from '../admin/src/lib/ai/scopes/blog/sources';
import { dropUndownloadableImages, IMAGE_LEFT_OUT } from '../admin/src/lib/ai/media-errors';
import type { AiMessage } from '../admin/src/lib/ai/types';
import { BLOG_TOOL_SPECS, buildBlogTools, createBlogPostInput } from '../admin/src/lib/ai/scopes/blog/tools';

const photo = (src: string, credit = 'Photo: Jo on Pexels'): ArticlePhoto => ({
  src,
  alt: 'A bowl of pho',
  creditHtml: credit,
  width: 1600,
  height: 1067,
});

describe('renderArticle', () => {
  it('keeps only the markup the site shows', () => {
    const { html, stripped } = renderArticle(
      [
        '# Big title',
        'Hello <script>alert(1)</script> **bold** and *soft*.',
        '#### Small heading',
        '![a photo](https://example.com/a.jpg)',
        '| a | b |\n| - | - |\n| 1 | 2 |',
        '`code`',
        '---',
      ].join('\n\n'),
    );
    expect(html).not.toMatch(/<script|<img|<table|<code|<hr|<h1|<h4/);
    expect(html).toContain('<h2>Big title</h2>');
    expect(html).toContain('<h3>Small heading</h3>');
    expect(html).toContain('<strong>bold</strong>');
    expect(html).toContain('<em>soft</em>');
    expect(html).toContain('a photo');
    expect(stripped).toEqual(expect.arrayContaining(['h1', 'html', 'image', 'table', 'code', 'rule']));
  });

  it('keeps allowed links, turns the others into text', () => {
    const result = renderArticle(
      [
        'Try [our pho](/menu/beef-pho/), [the stores](https://www.saigonexpress.com.au/stores),',
        '[a made-up page](/menu/nothing), [the ABC](https://www.abc.net.au/news/food), [another site](https://example.com/x)',
        'and [a script](javascript:alert(1)).',
      ].join(' '),
      {
        siteHost: 'saigonexpress.com.au',
        allowedInternal: new Set(['/menu/beef-pho', '/stores']),
        allowedExternal: new Set(['abc.net.au/news/food']),
      },
    );
    expect(result.html).toContain('<a href="/menu/beef-pho">our pho</a>');
    expect(result.html).toContain('<a href="/stores">the stores</a>');
    expect(result.html).toContain('href="https://www.abc.net.au/news/food" target="_blank" rel="noopener noreferrer"');
    expect(result.html).not.toMatch(/nothing|example\.com|javascript/);
    expect(result.html).toContain('a made-up page');
    expect(result.internalLinks).toEqual(['/menu/beef-pho', '/stores']);
    expect(result.externalLinks).toEqual(['abc.net.au/news/food']);
    expect(result.removedLinks).toHaveLength(3);
  });

  it('puts photos in their own lines, with credits, and the cover credit last', () => {
    const result = renderArticle('Intro.\n\n{{photo:1}}\n\nText with {{photo:2}} inside.\n\n{{photo:3}}\n\n{{image:1}}', {
      photos: new Map([
        [1, photo('https://cdn.example/1.webp')],
        [2, photo('https://cdn.example/2.webp')],
      ]),
      images: new Map([[1, photo('https://cdn.example/old.webp', 'Photo: ours')]]),
      coverCreditHtml: 'Cover photo: Sam on Unsplash',
    });
    expect(result.html).toContain(
      '<p><img src="https://cdn.example/1.webp" alt="A bowl of pho" width="1600" height="1067" loading="lazy" /></p><p><em>Photo: Jo on Pexels</em></p>',
    );
    expect(result.html).toContain('https://cdn.example/old.webp');
    expect(result.html).not.toContain('2.webp');
    expect(result.photoSlots).toEqual([1]);
    expect(result.imageSlots).toEqual([1]);
    expect(result.missingSlots).toEqual(['photo:3']);
    expect(result.misplacedSlots).toBe(1);
    expect(result.html.endsWith('<p><em>Cover photo: Sam on Unsplash</em></p>')).toBe(true);
    // Credits are not body text.
    expect(wordCount(result.html)).toBe(4);
  });
});

describe('article helpers', () => {
  it('makes slugs like the website does', () => {
    expect(seoSlug('Bánh Mì & Phở: a guide!')).toBe('banh-mi-pho-a-guide');
    expect(uniqueSlug('Pho recipe', ['pho-recipe', 'pho-recipe-2'])).toBe('pho-recipe-3');
    expect(uniqueSlug('!!!', [])).toBe('article');
  });

  it('cleans tags and cuts excerpts at a word', () => {
    expect(cleanTags(['#Pho', 'pho', '  Hobart  food ', ''])).toEqual(['Pho', 'Hobart food']);
    const cut = cutExcerpt('word '.repeat(50));
    expect(cut.length).toBeLessThanOrEqual(160);
    expect(cut.endsWith('word…')).toBe(true);
  });

  it('compares links without scheme, www, trailing slash or fragment', () => {
    expect(normaliseLink('https://www.ABC.net.au/news/')).toBe('abc.net.au/news');
    expect(normaliseLink('/menu/pho/#top')).toBe('/menu/pho');
    expect(normaliseLink('/menu?category=pho')).toBe('/menu?category=pho');
  });
});

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

const filler = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(' ');

function draft(markdown: string, overrides: Partial<ArticleDraft> = {}): ArticleDraft {
  const render = renderArticle(markdown, { allowedInternal: new Set(['/menu', '/catering']), allowedExternal: new Set() });
  return {
    title: 'Pho recipe: a slow beef broth at home',
    excerpt: 'Our pho recipe for a clear, fragrant beef broth: what to buy in Hobart, how long to simmer it, and how to serve it with fresh herbs at home.',
    category: 'RECIPES',
    tags: ['Pho', 'Recipe', 'Beef', 'Soup', 'Vietnamese'],
    primaryKeyword: 'pho recipe',
    postType: 'recipe',
    markdown,
    render,
    hasCover: true,
    ...overrides,
  };
}

const goodRecipe = [
  `This pho recipe makes a clear beef broth. ${filler(60)}`,
  'Serves: 4 | Prep time: 30 minutes | Cook time: 3 hours',
  '## Ingredients',
  '- 1 kg beef bones\n- 2 onions\n- 1 star anise',
  '## Method',
  '1. Char the onions.\n2. Simmer the bones.\n3. Serve.',
  `## Tips for this pho recipe\n\n${filler(850)} See [our menu](/menu) and [catering](/catering).`,
].join('\n\n');

describe('checkArticle', () => {
  it('passes a well-formed recipe', () => {
    const report = checkArticle(draft(goodRecipe));
    expect(report.errors).toEqual([]);
    expect(report.wordCount).toBeGreaterThan(900);
  });

  it('wants the keyword in the title, the opening and a ## heading', () => {
    const report = checkArticle(
      draft(goodRecipe.replace('This pho recipe', 'This soup').replace('Tips for this pho recipe', 'Tips'), {
        title: 'A slow beef broth',
      }),
    );
    expect(report.errors).toEqual(
      expect.arrayContaining([
        expect.stringContaining('title does not use'),
        expect.stringContaining('first 100 words'),
        expect.stringContaining('No ## heading'),
      ]),
    );
  });

  it('wants the recipe structure Google reads', () => {
    const report = checkArticle(draft(`Pho recipe. ${filler(950)}\n\n## Pho recipe notes\n\n[menu](/menu)`));
    expect(report.errors.join(' ')).toMatch(/Ingredients/);
    expect(report.errors.join(' ')).toMatch(/Method/);
    expect(report.errors.join(' ')).toMatch(/Serves/);
  });

  it('wants FAQs for a question keyword, and a source for news', () => {
    const md = `What is pho? ${filler(950)}\n\n## What is pho, really\n\n[menu](/menu) and [catering](/catering)`;
    const question = checkArticle(
      draft(md, { primaryKeyword: 'what is pho', title: 'What is pho?', category: 'FOOD GUIDE', postType: 'guide' }),
    );
    expect(question.errors.join(' ')).toMatch(/FAQs/);
    const news = checkArticle(
      draft(md, { primaryKeyword: 'what is pho', title: 'What is pho?', category: 'FOOD NEWS', postType: 'news' }),
    );
    expect(news.errors.join(' ')).toMatch(/source/);
  });

  it('flags short posts, missing links, removed links and photo slots', () => {
    const report = checkArticle(
      draft('Pho recipe [elsewhere](https://example.com).\n\n{{photo:2}}\n\n## Pho recipe', { photoSlotsGiven: [1] }),
    );
    const all = report.errors.join(' ');
    expect(all).toMatch(/only \d+ words/);
    expect(all).toMatch(/Link at least one page/);
    expect(all).toMatch(/not allowed/);
    expect(all).toMatch(/\{\{photo:2\}\}/);
    expect(all).toMatch(/without their line.*\{\{photo:1\}\}/);
  });

  it('warns about hype words and time words without a date', () => {
    const report = checkArticle(draft(goodRecipe.replace('Char the onions.', 'Delve in this weekend.')));
    expect(report.warnings.join(' ')).toMatch(/Hype words: ?.*delve|Hype words to avoid: delve/);
    expect(report.warnings.join(' ')).toMatch(/this weekend/);
  });

  it('matches a keyword by its words, accents and plurals aside', () => {
    expect(keywordInText('banh mi filling', 'Bánh mì fillings for a Hobart picnic')).toBe(true);
    expect(keywordInText('banh mi hobart', 'Bánh mì fillings')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Internal pages
// ---------------------------------------------------------------------------

describe('internal pages', () => {
  const pages = buildInternalPages({
    products: [
      { id: 1, slug: 'beef-pho', name: 'Beef Pho', product_type: 'alacarte' },
      { id: 7, name: 'Rice paper roll platter', product_type: 'catering' },
      { id: 9, name: 'Spring rolls 1kg', product_type: 'wholesale' },
    ],
    posts: [{ slug: 'what-is-pho', title: 'What is pho?' }],
    targetPages: ['/stores/old-store', '/menu?category=pho'],
    sitemapPaths: ['/', '/menu', '/stores/north-hobart', '/promotions/summer'],
  });
  const paths = internalPathSet(pages);

  it('lists pages from the database and the sitemap', () => {
    expect(paths.has('/menu/beef-pho')).toBe(true);
    expect(paths.has('/catering/7')).toBe(true);
    expect(paths.has('/news/what-is-pho')).toBe(true);
    expect(paths.has('/stores/north-hobart')).toBe(true);
    expect(paths.has('/menu?category=pho')).toBe(true);
    expect(paths.has('/promotions/summer')).toBe(true);
    // A keyword's store page counts only when the sitemap could not be read.
    expect(paths.has('/stores/old-store')).toBe(false);
  });

  it('puts the pages about the subject first', () => {
    const relevant = relevantPages(pages, 'beef pho broth', 40).map((p) => p.path);
    expect(relevant).toContain('/menu/beef-pho');
    expect(relevant.indexOf('/menu/beef-pho')).toBeLessThan(relevant.indexOf('/stores/north-hobart'));
  });

  it('reads English paths from a sitemap', () => {
    const xml =
      '<urlset><url><loc>https://saigonexpress.com.au/</loc></url><url><loc>https://saigonexpress.com.au/menu/</loc></url>' +
      '<url><loc>https://saigonexpress.com.au/vi/menu</loc></url><url><loc>https://saigonexpress.com.au/menu?category=pho&amp;x=1</loc></url></urlset>';
    expect(sitemapPaths(xml)).toEqual(['/', '/menu', '/menu?category=pho&x=1']);
  });
});

// ---------------------------------------------------------------------------
// Keywords, seasons, trends
// ---------------------------------------------------------------------------

let nextId = 1;
function keyword(text: string, fields: Partial<KeywordRow> = {}): KeywordRow {
  return {
    id: nextId++,
    keyword: text,
    normalized: normalizeKeyword(text),
    language: 'en',
    keyword_group: 'blog',
    category: 'Guides',
    priority: 'P2',
    target_page: '/news',
    notes: '',
    season_start: null,
    season_end: null,
    needs_research: false,
    status: 'active',
    source: 'csv',
    avg_monthly_searches: null,
    competition: null,
    cpc_low_aud: null,
    cpc_high_aud: null,
    monthly_searches: null,
    volume_updated: null,
    ...fields,
  };
}

describe('keywords', () => {
  it('normalises accents, case and spaces', () => {
    expect(normalizeKeyword('  Thịt   Kho  Đậu ')).toBe('thit kho dau');
  });

  it('reads seasons from notes, wrapping past December', () => {
    expect(parseSeason('season Nov-Dec; research')).toEqual({ start: 11, end: 12 });
    expect(parseSeason('Season January')).toEqual({ start: 1, end: 1 });
    expect(parseSeason('no season here')).toBeNull();
    const summer = parseSeason('season Dec-Feb');
    expect(inSeason(summer, 1)).toBe(true);
    expect(inSeason(summer, 6)).toBe(false);
    expect(inSeason(null, 6)).toBeNull();
  });

  it('ranks unused blog keywords: in season, then priority, then volume', () => {
    const rows = [
      keyword('pho recipe', { category: 'Recipes', priority: 'P1' }),
      keyword('banh mi guide', { priority: 'P3' }),
      keyword('christmas catering ideas', { priority: 'P3', season_start: 11, season_end: 12 }),
      keyword('winter soups', { priority: 'P1', season_start: 6, season_end: 8 }),
      keyword('bun cha guide', { priority: 'P2', avg_monthly_searches: 50 }),
      keyword('used topic', { priority: 'P1' }),
      keyword('paused topic', { priority: 'P1', status: 'paused' }),
      keyword('menu page', { priority: 'P1', target_page: '/menu' }),
    ];
    const seo = rankBlogCandidates(rows, { kind: 'seo', month: 12, used: new Set(['used topic']) });
    expect(seo.map((c) => c.keyword)).toEqual(['christmas catering ideas', 'bun cha guide', 'banh mi guide']);
    const recipes = rankBlogCandidates(rows, { kind: 'recipe', month: 12, used: new Set() });
    expect(recipes.map((c) => c.keyword)).toEqual(['pho recipe']);
    const all = rankBlogCandidates(rows, { kind: 'seo', month: 12, used: new Set(), includeOutOfSeason: true });
    expect(all.find((c) => c.keyword === 'winter soups')?.inSeason).toBe(false);
  });

  it('spots keywords that would compete', () => {
    expect(keywordOverlap('pho recipe', 'how to make pho')).toBe(1);
    expect(keywordsCompete('pho recipe', 'how to make pho at home')).toBe(true);
    expect(keywordsCompete('pho recipe', 'pho hobart')).toBe(false);
    expect(keywordsCompete('pho recipe', 'bun cha recipe')).toBe(false);
  });

  it('seeds trends with one P1 keyword per category in turn', () => {
    const rows = [
      keyword('pho', { keyword_group: 'dish', category: 'Pho', priority: 'P1' }),
      keyword('beef pho', { keyword_group: 'dish', category: 'Pho', priority: 'P1' }),
      keyword('banh mi', { keyword_group: 'dish', category: 'Banh mi', priority: 'P1' }),
      keyword('bánh mì', { keyword_group: 'dish', category: 'Banh mi', priority: 'P1' }),
      keyword('catering hobart', { keyword_group: 'catering', category: 'Catering', priority: 'P2' }),
    ];
    expect(trendSeeds(rows)).toEqual(['pho', 'banh mi', 'beef pho']);
  });

  it('trims trends like fbposter', () => {
    const t = (term: string, source: string, fields: Partial<TrendItem> = {}): TrendItem => ({
      term,
      source,
      region: null,
      volume: null,
      period: null,
      growth: null,
      growth_year: null,
      url: null,
      note: null,
      date: null,
      ...fields,
    });
    const items = [
      t('Cricket', 'wikipedia', { region: 'AU' }),
      t('pho near me', 'google_suggest'),
      t('Pho  near me', 'bing_suggest'),
      t('slow', 'google_ads', { growth: 5 }),
      t('fast', 'google_ads', { growth: 80 }),
    ];
    const trimmed = trimTrends(items).map((i) => `${i.source}:${i.term}`);
    expect(trimmed).toEqual(['google_suggest:pho near me', 'google_ads:fast', 'google_ads:slow']);
  });
});

describe('season (Hobart time)', () => {
  it('uses the Hobart date, not the machine or UTC date', () => {
    // 13:30 UTC on 9 December is 00:30 on 10 December in Hobart (AEDT, UTC+11).
    expect(hobartDate(new Date('2026-12-09T13:30:00Z'))).toEqual({ year: 2026, month: 12, day: 10 });
    expect(hobartDate(new Date('2026-12-09T12:30:00Z'))).toEqual({ year: 2026, month: 12, day: 9 });
  });

  it('knows the coming occasions, with real dates', () => {
    const now = new Date('2026-12-10T00:00:00Z');
    const names = upcomingOccasions(now).map((o) => o.name);
    expect(names.slice(0, 2)).toEqual(['Christmas Day', "New Year's Eve"]);
    expect(names).toContain('Lunar New Year / Tết');
    expect(upcomingOccasions(now).find((o) => o.name === 'Christmas Day')?.daysAway).toBe(15);
    expect(seasonNote(now)).toMatch(/^It is summer in Tasmania/);
    expect(seasonNote(now)).toContain('Saturday 6 February 2027');
  });

  it('has Lunar New Year for years ahead and computes Easter', () => {
    for (let year = 2027; year <= 2035; year++) expect(LUNAR_NEW_YEAR[year]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(easterSunday(2027)).toEqual({ year: 2027, month: 3, day: 28 });
    expect(easterSunday(2028)).toEqual({ year: 2028, month: 4, day: 16 });
  });
});

describe('Blog & SEO settings', () => {
  it('fills what is missing with defaults and clamps numbers', () => {
    const config = parseSeoConfig('{"webSearchMaxUses": 99, "photoProviders": ["pexels", "flickr"], "siteDomain": "https://www.example.com/x"}');
    expect(config.webSearchMaxUses).toBe(10);
    expect(config.photoProviders).toEqual(['pexels']);
    expect(config.siteDomain).toBe('example.com');
    expect(parseSeoConfig('not json')).toEqual(DEFAULT_SEO_CONFIG);
  });

  it('takes each key from the settings first, then the environment', () => {
    const setup = seoSetupFrom(
      (key) => ({ pexels_api_key: 'from-db' })[key],
      (name) => ({ PEXELS_API_KEY: 'from-env', PIXABAY_API_KEY: 'pix', GOOGLE_ADS_CUSTOMER_ID: '123-456-7890' })[name],
    );
    expect(setup.keys.pexels).toBe('from-db');
    expect(setup.keys.pixabay).toBe('pix');
    expect(setup.config.googleAdsCustomerId).toBe('1234567890');
  });
});

// ---------------------------------------------------------------------------
// Stock photos (fake fetch)
// ---------------------------------------------------------------------------

describe('stock photos', () => {
  const pexelsPhoto = {
    id: 42,
    width: 4000,
    height: 2600,
    alt: 'Bowl of pho with herbs',
    url: 'https://www.pexels.com/photo/42/',
    photographer: 'Jo Lee',
    photographer_url: 'https://www.pexels.com/@jo',
    src: { original: 'https://images.pexels.com/photos/42/a.jpeg', medium: 'https://images.pexels.com/photos/42/m.jpeg' },
  };
  const openverseImage = {
    id: '0d6b1e2c-0000-4000-8000-000000000001',
    title: 'Pho in Hanoi',
    width: 2048,
    height: 1365,
    url: 'https://live.staticflickr.com/1/pho.jpg',
    thumbnail: 'https://api.openverse.org/v1/images/x/thumb/',
    foreign_landing_url: 'https://www.flickr.com/photos/1',
    creator: 'Ana',
    license: 'by',
    license_version: '2.0',
    license_url: 'https://creativecommons.org/licenses/by/2.0/',
    mature: false,
  };
  const calls: string[] = [];
  const getJson: GetJson = async (url, headers) => {
    calls.push(url);
    if (url.startsWith('https://api.pexels.com/v1/search')) {
      expect(headers.Authorization).toBe('pexels-key');
      return { photos: [pexelsPhoto, { ...pexelsPhoto, id: 43, width: 800 }] };
    }
    if (url.startsWith('https://api.pexels.com/v1/photos/42')) return pexelsPhoto;
    if (url.startsWith('https://api.openverse.org/v1/images/?')) {
      return { results: [openverseImage, { ...openverseImage, id: 'x', license: 'by-nc' }, { ...openverseImage, id: 'y', width: 900, height: 1400 }] };
    }
    throw new Error(`unexpected ${url}`);
  };
  const options = { keys: { pexels: 'pexels-key' }, getJson };

  it('searches each library, keeps usable photos and reports failures per library', async () => {
    const { candidates, errors } = await searchPhotos('pho', {
      providers: ['pexels', 'openverse', 'pixabay'],
      exclude: new Set(),
      ...options,
    });
    expect(candidates.map((c) => c.key)).toEqual(['pexels:42', `openverse:${openverseImage.id}`]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^pixabay:/);
    const pexels = candidates[0];
    expect(pexels.thumbUrl).toBe(pexelsPhoto.src.medium);
    expect(describeCandidate(pexels)).toBe('pexels:42 | Pexels | 4000x2600 | Bowl of pho with herbs');
    expect(photoCreditHtml(pexels)).toBe(
      'Photo: <a href="https://www.pexels.com/@jo">Jo Lee</a> on <a href="https://www.pexels.com/">Pexels</a>',
    );
    expect(photoCreditHtml(candidates[1])).toMatch(/by Ana, <a href="https:\/\/creativecommons.org\/licenses\/by\/2.0\/">CC BY 2.0<\/a>$/);
  });

  it('leaves out photos already used', async () => {
    const { candidates } = await searchPhotos('pho', { providers: ['pexels'], exclude: new Set(['pexels:42']), ...options });
    expect(candidates).toEqual([]);
  });

  it('looks a photo up again by its key only', async () => {
    expect(parsePhotoKey('pexels:42')).toEqual({ provider: 'pexels', id: '42' });
    expect(parsePhotoKey('https://evil.example/x.jpg')).toBeNull();
    expect(parsePhotoKey('flickr:1')).toBeNull();
    expect((await lookupPhoto('pexels:42', options))?.sourceUrl).toMatch(/^https:\/\/images\.pexels\.com\//);
    expect(await lookupPhoto('catalogue:5', options)).toBeNull();
  });

  it('asks Wikimedia for a 500 px preview whatever width it rounded the photo to', async () => {
    const page = {
      pageid: 12269834,
      title: 'File:Salamanca Market 2010.jpg',
      imageinfo: [
        {
          mime: 'image/jpeg',
          width: 3000,
          height: 2000,
          url: 'https://upload.wikimedia.org/wikipedia/commons/5/5d/Salamanca_Market_2010.jpg',
          // Asked for 1600 px; Wikimedia now answers with its nearest set width.
          thumburl: 'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5d/Salamanca_Market_2010.jpg/1920px-Salamanca_Market_2010.jpg',
          thumbwidth: 1920,
          thumbheight: 1280,
          descriptionurl: 'https://commons.wikimedia.org/wiki/File:Salamanca_Market_2010.jpg',
          extmetadata: {
            LicenseShortName: { value: 'CC BY-SA 3.0' },
            Artist: {
              value:
                '<a href="//commons.wikimedia.org/wiki/User:JJ_Harrison">JJ Harrison</a> (<a href="https://www.jjharrison.com.au/">https://www.jjharrison.com.au/</a>)',
            },
          },
        },
      ],
    };
    const wiki: GetJson = async () => ({ query: { pages: [page] } });
    const photo = await lookupPhoto('wikimedia:12269834', { keys: {}, getJson: wiki });
    expect(photo?.thumbUrl).toBe(
      'https://thumb.wikimedia.org/wikipedia/commons/thumb/5/5d/Salamanca_Market_2010.jpg/500px-Salamanca_Market_2010.jpg',
    );
    expect(photo?.sourceUrl).toMatch(/\/1920px-/);
    expect(photo?.creator).toBe('JJ Harrison');
    expect(photo?.creatorUrl).toBe('https://commons.wikimedia.org/wiki/User:JJ_Harrison');
  });
});

// ---------------------------------------------------------------------------
// The Blog scope's tools and sources
// ---------------------------------------------------------------------------

describe('Blog scope tools', () => {
  it('has unique names, streams client tool inputs and adds the web tools', () => {
    const tools = buildBlogTools(7) as Array<Record<string, unknown>>;
    const names = tools.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    const client = tools.filter((t) => !t.type);
    expect(client).toHaveLength(BLOG_TOOL_SPECS.length);
    for (const tool of client) {
      expect(tool.eager_input_streaming).toBe(true);
      expect((tool.input_schema as { type: string }).type).toBe('object');
    }
    expect(tools.filter((t) => t.type)).toEqual([
      { type: 'web_search_20260318', name: 'web_search', max_uses: 7 },
      { type: 'web_fetch_20260318', name: 'web_fetch', max_uses: 7 },
    ]);
    expect((buildBlogTools(50) as Array<Record<string, unknown>>).at(-1)?.max_uses).toBe(10);
  });

  it('marks the tools that change things to run alone', () => {
    const writes = BLOG_TOOL_SPECS.filter((s) => s.write).map((s) => s.name).sort();
    expect(writes).toEqual([
      'add_keywords',
      'create_blog_post',
      'refresh_trends',
      'set_blog_post_status',
      'update_blog_post',
      'update_keywords',
    ]);
  });

  it('checks a new post’s input', () => {
    const base = {
      summary: 'New pho recipe',
      post_type: 'recipe',
      primary_keyword: 'pho recipe',
      title: 'Pho recipe: a slow beef broth',
      excerpt: 'x'.repeat(150),
      category: 'RECIPES',
      tags: ['Pho', 'Recipe', 'Beef', 'Soup', 'Vietnamese'],
      cover: null,
      content_markdown: 'y'.repeat(900),
    };
    expect(createBlogPostInput.safeParse(base).success).toBe(true);
    expect(createBlogPostInput.safeParse({ ...base, category: 'GOSSIP' }).success).toBe(false);
    expect(createBlogPostInput.safeParse({ ...base, inline_photos: [1, 2, 3].map((slot) => ({ slot, photo: 'pexels:1', alt: 'a' })) }).success).toBe(false);
  });

  it('collects only the pages the chat really searched, fetched or cited', () => {
    const urls = collectSourceUrls([
      { role: 'user', content: 'see https://user-said.example/page' },
      {
        role: 'assistant',
        content: [
          {
            type: 'web_search_tool_result',
            content: [
              { type: 'web_search_result', url: 'https://www.abc.net.au/news/food/', title: 'ABC', encrypted_content: 'https://hidden.example' },
            ],
          },
          { type: 'web_fetch_tool_result', content: { type: 'web_fetch_result', url: 'https://www.tasmania.com/events/taste' } },
          { type: 'tool_result', content: 'https://client-tool.example/x' },
          { type: 'text', text: 'See https://typed-in-text.example', citations: [{ type: 'web_search_result_location', url: 'https://cited.example/a' }] },
        ],
      },
    ]);
    expect([...urls].sort()).toEqual(['abc.net.au/news/food', 'cited.example/a', 'tasmania.com/events/taste']);
  });
});

describe('images Anthropic may not download', () => {
  // The error the API gave when Openverse's robots.txt turned its downloader away.
  const error =
    "Anthropic could not process the request: 400 This URL is disallowed by the website's robots.txt file. " +
    '(error_code: media_download_failed) { "error_code": "media_download_failed", "paths": [ ' +
    '"messages.2.content.0.content.2", "messages.2.content.0.content.4", "messages.3.content.1" ] }';
  const image = (url: string) => ({ type: 'image' as const, source: { type: 'url' as const, url } });
  const chat = (): AiMessage[] => [
    { role: 'user', content: 'Write a post' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_photos', input: {} }] },
    {
      role: 'user',
      content: [
        {
          type: 'tool_result',
          tool_use_id: 't1',
          content: [
            { type: 'text', text: 'photos' },
            { type: 'text', text: 'openverse:a' },
            image('https://api.openverse.org/v1/images/a/thumb/'),
            { type: 'text', text: 'openverse:b' },
            image('https://api.openverse.org/v1/images/b/thumb/'),
          ],
        },
      ],
    },
    { role: 'user', content: [{ type: 'text', text: 'look' }, image('https://example.com/x.jpg')] },
  ];

  it('swaps each named image for a note, nested in tool results or not', () => {
    const messages = chat();
    expect(dropUndownloadableImages(messages, error)).toBe(3);
    const result = (messages[2].content as Array<{ content: Array<{ type: string; text?: string }> }>)[0].content;
    expect(result.map((b) => b.type)).toEqual(['text', 'text', 'text', 'text', 'text']);
    expect(result[2].text).toBe(IMAGE_LEFT_OUT);
    expect((messages[3].content as Array<{ type: string }>)[1].type).toBe('text');
    // Done once: the same error again changes nothing.
    expect(dropUndownloadableImages(messages, error)).toBe(0);
  });

  it('leaves other errors and blocks that are not images alone', () => {
    const messages = chat();
    expect(dropUndownloadableImages(messages, '400 Something else (messages.2.content.0.content.2)')).toBe(0);
    expect(dropUndownloadableImages(messages, 'media_download_failed "messages.2.content.0.content.1"')).toBe(0);
    expect(dropUndownloadableImages(messages, 'media_download_failed "messages.9.content.0"')).toBe(0);
  });
});
