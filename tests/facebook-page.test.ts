/**
 * The Edge Functions' Facebook and trend code (supabase/functions/_shared/facebook, _shared/trends)
 * with made-up answers: no request reaches Meta, Google, Bing or Wikimedia. Covers the exact Graph
 * requests per post type and schedule, the checks, the digest shared with fbposter, the duplicate
 * guard, "unknown" when a write's connection drops, token redaction, the sitemap, and the free
 * trend sources against the keyword tool's own test cases (scripts/lib/trend-sources.test.mjs).
 *
 * Run with `npm run test:ai`.
 */
import { describe, expect, it } from 'vitest';

import { GraphClient, GraphError, redact, REDACTED, requirePostId } from '../supabase/functions/_shared/facebook/graph.ts';
import {
  blockingEvent,
  buildPlan,
  digestInput,
  finalWithMedia,
  postDigest,
  type PostRow,
  type PublishEvent,
  validatePost,
} from '../supabase/functions/_shared/facebook/publish.ts';
import { isSitemapIndex, sitemapLocations, sitemapPaths, siteOrigin } from '../supabase/functions/_shared/facebook/site.ts';
import { FREE_SOURCES, parseSeeds, DEFAULT_SEEDS } from '../supabase/functions/_shared/trends/free-sources.ts';

const NOW = new Date('2026-12-07T00:00:00Z');
const image = (n: number) => ({ url: `https://cdn.saigonexpress.com.au/facebook/posts/${n}.jpg`, sha256: `${n}`.repeat(64).slice(0, 64) });

function post(fields: Partial<PostRow> = {}): PostRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    name: 'auto-2026-12-07-cold-snap-pho',
    status: 'draft',
    post_type: 'photo',
    caption: 'Cold snap? Pho fixes that.',
    link: null,
    images: [image(1)],
    schedule_at: null,
    ...fields,
  };
}

// ---------------------------------------------------------------------------
// The requests
// ---------------------------------------------------------------------------

describe('the Graph requests for a post', () => {
  it('posts one photo with its caption', () => {
    const plan = buildPlan(post(), '123');
    expect(plan.uploads).toEqual([]);
    expect(plan.final).toEqual({
      method: 'POST',
      path: '123/photos',
      data: { url: image(1).url, caption: 'Cold snap? Pho fixes that.' },
    });
    expect(plan.scheduled).toBe(false);
  });

  it('schedules one photo', () => {
    const at = '2026-12-08T09:00:00.000Z';
    const plan = buildPlan(post({ schedule_at: at }), '123');
    expect(plan.final.data).toMatchObject({ published: 'false', scheduled_publish_time: String(Date.parse(at) / 1000) });
    expect(plan.scheduled).toBe(true);
  });

  it('uploads several photos unpublished, then attaches them to one feed post', () => {
    const plan = buildPlan(post({ post_type: 'photos', images: [image(1), image(2)] }), '123');
    expect(plan.uploads.map((call) => call.data)).toEqual([
      { url: image(1).url, published: 'false' },
      { url: image(2).url, published: 'false' },
    ]);
    expect(plan.final.path).toBe('123/feed');
    const final = finalWithMedia(plan, ['111', '222']);
    expect(final.data).toMatchObject({
      message: 'Cold snap? Pho fixes that.',
      'attached_media[0]': '{"media_fbid":"111"}',
      'attached_media[1]': '{"media_fbid":"222"}',
    });
  });

  it('marks the photos of a scheduled post as temporary and scheduled, as Meta requires', () => {
    const plan = buildPlan(post({ post_type: 'photos', images: [image(1), image(2)], schedule_at: '2026-12-08T09:00:00Z' }), '123');
    expect(plan.uploads[0].data).toMatchObject({ published: 'false', temporary: 'true' });
    expect(plan.final.data).toMatchObject({ published: 'false', unpublished_content_type: 'SCHEDULED' });
  });

  it('sends a link post with its link, and shows a placeholder Page before one is connected', () => {
    const plan = buildPlan(post({ post_type: 'link', images: [], link: 'https://saigonexpress.com.au/catering/31?utm_source=facebook' }), null);
    expect(plan.final).toEqual({
      method: 'POST',
      path: '{page_id}/feed',
      data: { message: 'Cold snap? Pho fixes that.', link: 'https://saigonexpress.com.au/catering/31?utm_source=facebook' },
    });
  });
});

describe('what stops a post', () => {
  it.each([
    [{ post_type: 'photo' as const, images: [] }, 'takes 1 image'],
    [{ post_type: 'photos' as const, images: [image(1)] }, 'at least 2'],
    [{ post_type: 'link' as const, images: [], link: 'http://saigonexpress.com.au' }, 'https://'],
    [{ post_type: 'text' as const, images: [image(1)] }, 'has no images'],
    [{ images: [{ url: 'http://example.com/x.jpg' }] }, 'public https address'],
    [{ schedule_at: '2026-12-07T00:05:00Z' }, 'too soon'],
    [{ schedule_at: '2027-02-01T00:00:00Z' }, 'too far ahead'],
  ])('%#: %s', (fields, expected) => {
    expect(validatePost(post(fields), NOW).join(' ')).toContain(expected);
  });

  it('lets a good post through', () => {
    expect(validatePost(post({ schedule_at: '2026-12-08T09:00:00Z' }), NOW)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// The digest and the duplicate guard
// ---------------------------------------------------------------------------

describe('the digest shared with fbposter', () => {
  it('is sha256 of type, link, image hashes and text, without the schedule', async () => {
    const one = post({ images: [image(1), { url: 'https://cdn.saigonexpress.com.au/x.jpg' }] as PostRow['images'] });
    expect(digestInput(one)).toBe(`photo\n\n${image(1).sha256},https://cdn.saigonexpress.com.au/x.jpg\nCold snap? Pho fixes that.`);
    const digest = await postDigest(one);
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(await postDigest({ ...one, schedule_at: '2026-12-08T09:00:00Z' } as PostRow)).toBe(digest);
    expect(await postDigest({ ...one, caption: 'Cold snap? Pho fixes that!' })).not.toBe(digest);
  });

  it('matches a known value', async () => {
    // sha256 of "text\n\n\nHello": fbposter's database mode hashes the same text.
    expect(await postDigest({ post_type: 'text', link: null, images: [], caption: 'Hello' })).toBe('a55259c8152335f4df89185725048610538178641ee651cf5a067bbf02da36f6');
  });
});

describe('the duplicate guard', () => {
  const event = (fields: Partial<PublishEvent>): PublishEvent => ({
    attempt_id: 'a1',
    event: 'attempt',
    post_id: '00000000-0000-4000-8000-000000000001',
    post_name: 'auto-2026-12-07-cold-snap-pho',
    digest: 'd1',
    fb_post_id: null,
    permalink: null,
    at: '2026-12-07T00:00:00Z',
    ...fields,
  });
  const me = post();

  it('blocks the same content published before', () => {
    const published = event({ event: 'published', fb_post_id: '1_2', at: '2026-12-07T00:01:00Z', post_id: 'other', post_name: 'x' });
    expect(blockingEvent([event({ post_id: 'other', post_name: 'x' }), published], me, 'd1')).toEqual(published);
    expect(blockingEvent([published], me, 'd2')).toBeNull();
  });

  it('lets it through once that post was deleted', () => {
    const published = event({ event: 'published', fb_post_id: '1_2', at: '2026-12-07T00:01:00Z' });
    const deleted = event({ attempt_id: 'a2', event: 'deleted', fb_post_id: '1_2', at: '2026-12-07T01:00:00Z' });
    expect(blockingEvent([published, deleted], me, 'd1')).toBeNull();
  });

  it('blocks after an attempt with no clear result, even with a fixed typo', () => {
    const unclear = event({ event: 'unknown', at: '2026-12-07T00:01:00Z' });
    expect(blockingEvent([event({}), unclear], me, 'another digest')).toEqual(unclear);
  });

  it('does not block after a clear failure', () => {
    const failed = event({ event: 'failed', at: '2026-12-07T00:01:00Z' });
    expect(blockingEvent([event({}), failed], me, 'd1')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The Graph client
// ---------------------------------------------------------------------------

const TOKEN = 'EAAB' + 'x'.repeat(40);

function client(answer: (url: URL, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: URL; init: RequestInit }> = [];
  const fetcher = (async (input: URL | RequestInfo, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push({ url, init: init ?? {} });
    return answer(url, init ?? {});
  }) as typeof fetch;
  return { graph: new GraphClient(TOKEN, 'v26.0', [], fetcher), calls };
}

describe('the Graph client', () => {
  it('sends the token as a header, never in the address', async () => {
    const { graph, calls } = client(() => Response.json({ id: '1_2' }));
    await graph.execute({ method: 'POST', path: '123/feed', data: { message: 'Hi' } });
    expect(calls[0].url.toString()).toBe('https://graph.facebook.com/v26.0/123/feed');
    expect(calls[0].url.toString()).not.toContain(TOKEN);
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(String(calls[0].init.body)).toBe('message=Hi');
  });

  it('calls a dropped connection during a write "unknown", and during a read a network error', async () => {
    const { graph } = client(() => {
      throw new TypeError('connection reset');
    });
    await expect(graph.execute({ method: 'POST', path: '123/feed', data: {} })).rejects.toMatchObject({ kind: 'unknown' });
    await expect(graph.me()).rejects.toMatchObject({ kind: 'network' });
  });

  it('calls a server error during a write "unknown", and a refusal a plain error', async () => {
    const server = client(() => Response.json({ error: { code: 2, message: 'Service unavailable' } }, { status: 503 }));
    await expect(server.graph.execute({ method: 'POST', path: '123/feed', data: {} })).rejects.toMatchObject({ kind: 'unknown' });
    const refused = client(() => Response.json({ error: { code: 190, error_subcode: 463, message: 'expired' } }, { status: 400 }));
    const error = await refused.graph.execute({ method: 'POST', path: '123/feed', data: {} }).catch((err: GraphError) => err);
    expect(error).toBeInstanceOf(GraphError);
    expect((error as GraphError).kind).toBe('graph');
    expect((error as GraphError).message).toContain('it has expired');
  });

  it('hides tokens in what Meta sends back', async () => {
    const { graph } = client(() =>
      Response.json({ error: { code: 100, message: `Bad value access_token=${TOKEN} in https://x?access_token=${TOKEN}` } }, { status: 400 }),
    );
    const error = (await graph.execute({ method: 'POST', path: '123/feed', data: {} }).catch((err) => err)) as GraphError;
    expect(error.message).not.toContain(TOKEN);
    expect(JSON.stringify(error.details.raw)).not.toContain(TOKEN);
    expect(redact(`Bearer ${TOKEN} and 1234567890|abcdefghijklmnop`)).toBe(`Bearer ${REDACTED} and ${REDACTED}`);
  });

  it('refuses anything but a post id in a delete', () => {
    expect(() => requirePostId('123_456')).not.toThrow();
    expect(() => requirePostId('123/feed')).toThrow(GraphError);
    expect(() => requirePostId('../me')).toThrow(GraphError);
  });
});

// ---------------------------------------------------------------------------
// The website's pages
// ---------------------------------------------------------------------------

describe('the sitemap', () => {
  const XML = `<?xml version="1.0"?><urlset>
    <url><loc>https://saigonexpress.com.au/</loc></url>
    <url><loc>https://saigonexpress.com.au/menu/pho-bo</loc></url>
    <url><loc>https://www.saigonexpress.com.au/catering/31/</loc></url>
    <url><loc>https://saigonexpress.com.au/vi/menu</loc></url>
    <url><loc>https://other.example.com/menu</loc></url>
    <url><loc>https://saigonexpress.com.au/a?b=1&amp;c=2</loc></url>
  </urlset>`;

  it('keeps the English pages of our own hosts', () => {
    expect(sitemapPaths(XML, 'https://saigonexpress.com.au')).toEqual(['/', '/a', '/catering/31', '/menu/pho-bo']);
    expect(sitemapLocations(XML)).toContain('https://saigonexpress.com.au/a?b=1&c=2');
    expect(isSitemapIndex('<sitemapindex><sitemap><loc>x</loc></sitemap></sitemapindex>')).toBe(true);
    expect(isSitemapIndex(XML)).toBe(false);
  });

  it('only reads an https site address', () => {
    expect(siteOrigin('https://saigonexpress.com.au/en')).toBe('https://saigonexpress.com.au');
    expect(siteOrigin('http://saigonexpress.com.au')).toBeNull();
    expect(siteOrigin('')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// The free trend sources (the keyword tool's own cases)
// ---------------------------------------------------------------------------

const FEED = `<?xml version="1.0"?><rss><channel>
<item>
  <title>weather tomorrow</title>
  <ht:approx_traffic>2,000+</ht:approx_traffic>
  <pubDate>Mon, 7 Dec 2026 10:00:00 -0800</pubDate>
  <ht:news_item><ht:news_item_title>Storm warning for Hawaii</ht:news_item_title><ht:news_item_url>https://example.com/hawaii</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title><![CDATA[Hobart set for 30&#176; scorcher]]></ht:news_item_title><ht:news_item_url>https://example.com/hobart</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title>Storm warning for Hawaii</ht:news_item_title><ht:news_item_url>https://example.com/again</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title>Rain &amp; wind in Sydney</ht:news_item_title><ht:news_item_url>https://example.com/sydney</ht:news_item_url></ht:news_item>
  <ht:news_item><ht:news_item_title>A fourth story</ht:news_item_title><ht:news_item_url>https://example.com/four</ht:news_item_url></ht:news_item>
</item>
<item><title>no stories</title><ht:approx_traffic>500+</ht:approx_traffic></item>
</channel></rss>`;

function sources(answer: (url: string, calls: string[]) => Response) {
  const calls: string[] = [];
  const fetcher = (async (input: URL | RequestInfo) => {
    const url = String(input);
    calls.push(url);
    return answer(url, calls);
  }) as typeof fetch;
  return { options: { seeds: ['pho'], fetcher, pause: async () => {}, now: () => NOW }, calls };
}

describe('the free trend sources', () => {
  it('Google Trends keeps up to three different stories for each search', async () => {
    const { options, calls } = sources(() => new Response(FEED));
    const items = await FREE_SOURCES.google_trends(options);
    expect(calls).toEqual(['https://trends.google.com/trending/rss?geo=AU', 'https://trends.google.com/trending/rss?geo=AU-TAS']);
    const [weather, quiet] = items;
    expect(weather).toMatchObject({ term: 'weather tomorrow', volume: 2000, url: 'https://example.com/hawaii', date: '2026-12-07' });
    expect(weather.note).toBe('Storm warning for Hawaii / Hobart set for 30° scorcher / Rain & wind in Sydney');
    expect(quiet.note).toBe('');
    expect(items.map((item) => item.region)).toEqual(['AU', 'AU', 'AU-TAS', 'AU-TAS']);
  });

  it('an empty feed is a failure, not an empty list', async () => {
    const { options } = sources(() => new Response('<rss><channel></channel></rss>'));
    await expect(FREE_SOURCES.google_trends(options)).rejects.toThrow(/empty/);
  });

  it('suggestions share a whole word with what was typed, and none repeats', async () => {
    const phrases: Record<string, string[]> = {
      pho: ['pho', 'pho near me', 'phone repair', 'viral food festival', 'pho hobart'],
      'viral food': ['viral food festival', 'viral food', 'viral food tiktok'],
    };
    const { options, calls } = sources((url) => {
      const query = new URL(url).searchParams;
      const typed = query.get('q') ?? query.get('query') ?? '';
      return Response.json([typed, phrases[typed] ?? []]);
    });
    const google = await FREE_SOURCES.google_suggest(options);
    expect(google.map((item) => [item.term, item.note])).toEqual([
      ['viral food festival', 'suggested for "viral food"'],
      ['viral food tiktok', 'suggested for "viral food"'],
      ['pho near me', 'suggested for "pho"'],
      ['pho hobart', 'suggested for "pho"'],
    ]);
    const bing = await FREE_SOURCES.bing_suggest(options);
    expect(calls.some((url) => url.startsWith('https://api.bing.com/osjson.aspx?mkt=en-AU&query=pho'))).toBe(true);
    expect(bing).toHaveLength(4);
  });

  it("Wikipedia: our pages by growth, then Australia's most read without the site's own pages", async () => {
    const { options, calls } = sources((url, earlier) => {
      if (url.includes('/per-article/')) {
        const views = url.includes('/Laksa/') ? [...Array(21).fill(10), ...Array(7).fill(20)] : Array(28).fill(10);
        return Response.json({ items: views.map((count: number) => ({ views: count })) });
      }
      if (url.includes('/top-per-country/')) {
        if (!earlier.some((other) => other !== url && other.includes('/top-per-country/'))) return new Response('', { status: 404 });
        const articles = [
          { article: 'Main_Page', project: 'en.wikipedia', views_ceil: 900000 },
          { article: 'Special:Search', project: 'en.wikipedia', views_ceil: 500000 },
          { article: 'Taste_of_Summer', project: 'en.wikipedia', views_ceil: 3000 },
          { article: 'Pho', project: 'de.wikipedia', views_ceil: 2000 },
        ];
        return Response.json({ items: [{ articles }] });
      }
      throw new Error(`unexpected request: ${url}`);
    });
    const items = await FREE_SOURCES.wikipedia(options);
    const [first] = items;
    expect([first.term, first.growth, first.volume, first.region]).toEqual(['Laksa', 100, 140, 'world']);
    expect(items.filter((item) => item.region === 'AU').map((item) => [item.term, item.volume, item.note])).toEqual([
      ['Taste of Summer', 3000, 'among the most read pages in Australia'],
    ]);
    expect(calls.filter((url) => url.includes('/top-per-country/'))).toHaveLength(2);
  });

  it('reads the trend keywords as a JSON list or lines', () => {
    expect(parseSeeds('["Pho", "banh mi", "Phở"]')).toEqual(['pho', 'banh mi']);
    expect(parseSeeds('pho\n\nBanh Mi\npho')).toEqual(['pho', 'banh mi']);
    expect(parseSeeds('')).toEqual(DEFAULT_SEEDS);
  });
});
