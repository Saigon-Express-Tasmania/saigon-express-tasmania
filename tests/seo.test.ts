/**
 * SEO helpers for the dynamic pages (no network, no database): the slug rule
 * shared by the admin, the blog writer and the catering backfill migration, the
 * RSS feed, the /news structured data, sitemap images, catering item paths and
 * IndexNow. Run with `npm run test:seo`.
 */
import { describe, expect, it, vi } from 'vitest';

import { MAX_SLUG_LENGTH, SLUG_PATTERN, slugFromName } from '../admin/src/lib/slug.ts';
import { seoSlug, uniqueSlug } from '../supabase/functions/_shared/blog/article.ts';
import { cateringItemDetailPath, parseNumericCateringItemId } from '@/lib/catering-item-routes';
import {
  INDEXNOW_ENDPOINT,
  indexNowKey,
  indexNowPayload,
  recentlyChangedPostUrls,
  submitIndexNow,
} from '@/lib/indexnow';
import { buildBlogListNode } from '@/lib/json-ld/blog';
import { buildRssFeed, escapeXml, rssDate, RSS_ITEM_LIMIT } from '@/lib/rss';
import { safeDecodeSegment } from '@/lib/route-segment';
import { escapeSitemapUrl, toSitemapEntries } from '@/lib/sitemap-entries';
import type { BlogPost } from '@/types';

const SITE = 'https://saigonexpress.com.au';
const SOFT_HYPHEN = String.fromCharCode(0xad);
const ZERO_WIDTH_SPACE = String.fromCharCode(0x200b);
const CURLY_APOSTROPHE = String.fromCharCode(0x2019);

function post(overrides: Partial<BlogPost> = {}): BlogPost {
  return {
    id: 1,
    slug: 'banh-mi-guide',
    title: 'Bánh mì guide',
    excerpt: 'Everything about bánh mì.',
    category: 'news',
    featuredImageUrl: null,
    newsLogoImageUrl: null,
    publishedAt: '2026-12-01T00:00:00.000Z',
    updatedAt: '2026-12-02T00:00:00.000Z',
    viewCount: 0,
    ...overrides,
  };
}

describe('slug rule', () => {
  it('turns accents and đ into plain letters and drops apostrophes', () => {
    expect(slugFromName("Hobart's best bánh mì")).toBe('hobarts-best-banh-mi');
    expect(slugFromName(`Chef${CURLY_APOSTROPHE}s Suggestions`)).toBe('chefs-suggestions');
    expect(slugFromName('Đồ ăn Việt Nam')).toBe('do-an-viet-nam');
    expect(slugFromName('Hobart City F.C.')).toBe('hobart-city-f-c');
  });

  it('drops soft hyphens and zero-width characters instead of splitting words', () => {
    expect(slugFromName(`Ta${SOFT_HYPHEN}smania`)).toBe('tasmania');
    expect(slugFromName(`Bánh${ZERO_WIDTH_SPACE}mì`)).toBe('banhmi');
  });

  it('cuts long names at a word, never past the limit', () => {
    const name = 'Saigon Express featured by SBS Vietnamese and VietnamPlus bringing Vietnamese flavours to Tasmania';
    const slug = slugFromName(name);
    expect(slug.length).toBeLessThanOrEqual(MAX_SLUG_LENGTH);
    expect(slug).toBe('saigon-express-featured-by-sbs-vietnamese-and-vietnamplus-bringing-vietnamese');
    expect(slugFromName('a'.repeat(120))).toHaveLength(MAX_SLUG_LENGTH);
  });

  it('gives slugs the database accepts', () => {
    for (const name of ["Hobart's best bánh mì", '  --Phở!!  ', 'Teacake Platter (12)']) {
      expect(slugFromName(name)).toMatch(SLUG_PATTERN);
    }
    expect(slugFromName('!!!')).toBe('');
    expect(SLUG_PATTERN.test('Teacake-Platter')).toBe(false);
    expect(SLUG_PATTERN.test('teacake--platter')).toBe(false);
  });

  it('is the same rule for the blog writer, which keeps seoSlug for categories', () => {
    expect(uniqueSlug("Hobart's best bánh mì", [])).toBe(slugFromName("Hobart's best bánh mì"));
    expect(uniqueSlug(`Ta${SOFT_HYPHEN}smania eats`, ['tasmania-eats'])).toBe('tasmania-eats-2');
    expect(seoSlug("Chef's Suggestions")).toBe('chef-s-suggestions');
  });
});

describe('catering item paths', () => {
  it('uses the slug when there is one, else the id', () => {
    expect(cateringItemDetailPath({ id: 31, slug: 'teacake-platter' })).toBe('/catering/teacake-platter');
    expect(cateringItemDetailPath({ id: 31, slug: '' })).toBe('/catering/31');
    expect(cateringItemDetailPath({ id: 31 })).toBe('/catering/31');
  });

  it('tells ids from slugs', () => {
    expect(parseNumericCateringItemId('31')).toBe(31);
    expect(parseNumericCateringItemId('teacake-platter')).toBeNull();
    expect(parseNumericCateringItemId('31-teacake')).toBeNull();
  });

  it('decodes a URL segment without throwing on bad escapes', () => {
    expect(safeDecodeSegment('b%C3%A1nh-m%C3%AC')).toBe('bánh-mì');
    expect(safeDecodeSegment('%E0%A4%A')).toBe('%E0%A4%A');
  });
});

describe('RSS feed', () => {
  it('escapes text and dates items in RFC 822', () => {
    const xml = buildRssFeed(
      [
        post({ slug: 'newest', title: 'Phở & rolls <hot>', publishedAt: '2026-12-10T08:30:00.000Z', updatedAt: '2026-12-10T09:00:00.000Z' }),
        post({ slug: 'older', title: 'Older', excerpt: null }),
      ],
      { description: 'News & recipes' },
    );

    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(xml).toContain('<description>News &amp; recipes</description>');
    expect(xml).toContain('<title>Phở &amp; rolls &lt;hot&gt;</title>');
    expect(xml).toContain(`<link>${SITE}/news/newest</link>`);
    expect(xml).toContain(`<guid isPermaLink="true">${SITE}/news/newest</guid>`);
    expect(xml).toContain('<pubDate>Thu, 10 Dec 2026 08:30:00 GMT</pubDate>');
    expect(xml).toContain('<lastBuildDate>Thu, 10 Dec 2026 09:00:00 GMT</lastBuildDate>');
    expect(xml).toContain(`<atom:link href="${SITE}/rss.xml" rel="self" type="application/rss+xml" />`);
    expect(xml.match(/<item>/g)).toHaveLength(2);
    expect(xml).not.toContain('<description></description>');
  });

  it('lists at most RSS_ITEM_LIMIT posts', () => {
    const posts = Array.from({ length: RSS_ITEM_LIMIT + 5 }, (_, i) => post({ id: i, slug: `post-${i}` }));
    expect(buildRssFeed(posts, { description: 'x' }).match(/<item>/g)).toHaveLength(RSS_ITEM_LIMIT);
  });

  it('formats and escapes helpers', () => {
    expect(escapeXml(`a&b<c>"d"'e'`)).toBe('a&amp;b&lt;c&gt;&quot;d&quot;&apos;e&apos;');
    expect(rssDate('not a date')).toBeNull();
    expect(rssDate(null)).toBeNull();
  });
});

describe('/news structured data', () => {
  it('lists every article URL in order', () => {
    const node = buildBlogListNode([post({ slug: 'one' }), post({ slug: 'two' })], {
      name: 'News',
      description: 'Latest',
      locale: 'en',
    });
    expect(node['@type']).toBe('CollectionPage');
    expect(node.url).toBe(`${SITE}/news`);
    expect(node.mainEntity.numberOfItems).toBe(2);
    expect(node.mainEntity.itemListElement).toEqual([
      { '@type': 'ListItem', position: 1, url: `${SITE}/news/one` },
      { '@type': 'ListItem', position: 2, url: `${SITE}/news/two` },
    ]);
  });
});

describe('sitemap images', () => {
  it('escapes & once and leaves entities alone', () => {
    expect(escapeSitemapUrl('https://images.unsplash.com/p?w=1200&h=630')).toBe(
      'https://images.unsplash.com/p?w=1200&amp;h=630',
    );
    expect(escapeSitemapUrl('https://x.test/a?b=1&amp;c=2')).toBe('https://x.test/a?b=1&amp;c=2');
  });

  it('adds escaped images to every locale entry', () => {
    const images = ['https://cdn.saigonexpress.com.au/a.webp', 'https://images.unsplash.com/p?w=1&h=2'];
    const english = toSitemapEntries({ path: '/news/one', englishOnly: true, images });
    expect(english).toHaveLength(1);
    expect(english[0]).toMatchObject({
      url: `${SITE}/news/one`,
      images: ['https://cdn.saigonexpress.com.au/a.webp', 'https://images.unsplash.com/p?w=1&amp;h=2'],
    });

    const both = toSitemapEntries({ path: '/menu/pho', images: images.slice(0, 1) });
    expect(both.length).toBeGreaterThan(1);
    for (const entry of both) expect(entry.images).toEqual(images.slice(0, 1));

    expect(toSitemapEntries({ path: '/about' })[0]).not.toHaveProperty('images');
  });
});

describe('IndexNow', () => {
  const now = Date.parse('2026-12-11T12:00:00.000Z');
  const hoursAgo = (hours: number) => new Date(now - hours * 3_600_000).toISOString();

  it('accepts only keys IndexNow allows', () => {
    expect(indexNowKey('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe('0f8fad5b-d9cb-469f-a165-70867728950e');
    expect(indexNowKey('  abcdefgh  ')).toBe('abcdefgh');
    expect(indexNowKey('short')).toBeNull();
    expect(indexNowKey('has space in it')).toBeNull();
    expect(indexNowKey('')).toBeNull();
  });

  it('picks live posts published or edited in the last two hours, plus /news', () => {
    const urls = recentlyChangedPostUrls(
      [
        { slug: 'just-published', published_at: hoursAgo(1), updated_at: hoursAgo(1) },
        { slug: 'old-but-edited', published_at: hoursAgo(72), updated_at: hoursAgo(0.5) },
        { slug: 'untouched', published_at: hoursAgo(72), updated_at: hoursAgo(5) },
        { slug: 'scheduled', published_at: hoursAgo(-3), updated_at: hoursAgo(0.1) },
        { slug: 'never-published', published_at: null, updated_at: hoursAgo(0.1) },
      ],
      now,
    );
    expect(urls).toEqual([`${SITE}/news/just-published`, `${SITE}/news/old-but-edited`, `${SITE}/news`]);
    expect(recentlyChangedPostUrls([{ slug: 'untouched', published_at: hoursAgo(72) }], now)).toEqual([]);
  });

  it('sends only this site’s URLs with the key location', () => {
    const payload = indexNowPayload([`${SITE}/news/a`, `${SITE}/news/a`, 'https://evil.test/x'], 'abcdefgh');
    expect(payload).toEqual({
      host: 'saigonexpress.com.au',
      key: 'abcdefgh',
      keyLocation: `${SITE}/indexnow-key.txt`,
      urlList: [`${SITE}/news/a`],
    });
  });

  it('posts the payload and reports the answer without throwing', async () => {
    const fetchOk = vi.fn(async () => new Response(null, { status: 202 }));
    await expect(submitIndexNow([`${SITE}/news/a`], 'abcdefgh', fetchOk)).resolves.toEqual({
      submitted: 1,
      status: 202,
    });
    const [url, init] = fetchOk.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(INDEXNOW_ENDPOINT);
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body)).urlList).toEqual([`${SITE}/news/a`]);

    const fetchRefused = vi.fn(async () => new Response(null, { status: 403, statusText: 'Forbidden' }));
    await expect(submitIndexNow([`${SITE}/news/a`], 'abcdefgh', fetchRefused)).resolves.toEqual({
      error: 'IndexNow answered 403 Forbidden',
    });

    const fetchDown = vi.fn(async () => {
      throw new Error('network down');
    });
    await expect(submitIndexNow([`${SITE}/news/a`], 'abcdefgh', fetchDown)).resolves.toEqual({
      error: 'network down',
    });

    const fetchUnused = vi.fn();
    await expect(submitIndexNow([], 'abcdefgh', fetchUnused)).resolves.toHaveProperty('skipped');
    expect(fetchUnused).not.toHaveBeenCalled();
  });
});
