/**
 * The admin assistant's Facebook posts scope, without any model, database or network: the word
 * and link checks (with fbposter's own test cases), names and times, the drawing and check
 * prompts, the AI label in JPEGs, the picture fingerprint (against fbposter's Pillow code), the
 * tool schemas, and the rule that the scope cannot publish.
 *
 * Run with `npm run test:ai`. Only pure admin modules are imported (no "@/" imports).
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  captionWarnings,
  freeName,
  fromHobart,
  hobartParts,
  linkFor,
  sameText,
  scheduleIssue,
  type SiteInfo,
  slug,
  suggestedTime,
  tagged,
  textWarnings,
} from '../admin/src/lib/ai/scopes/facebook/checks';
import { drawingBrief, eventPages, fetchDomains, playbookPosts } from '../admin/src/lib/ai/scopes/facebook/prompts';
import { CELLS, lookFromRgba, sameLook } from '../admin/src/lib/ai/scopes/facebook/look';
import { AI_LABEL, hasAiLabel, jpegSegments, readXmp, withAiLabel } from '../admin/src/lib/ai/scopes/facebook/xmp';
import { trimTrends, type Trend, usedLines } from '../admin/src/lib/ai/scopes/facebook/planning';
import {
  buildFacebookTools,
  drawPostImageInput,
  FACEBOOK_TOOL_SPECS,
  savePostDraftInput,
} from '../admin/src/lib/ai/scopes/facebook/tools';

const SITE: SiteInfo = {
  site: 'https://saigonexpress.com.au',
  pages: ['/', '/menu', '/menu/pho-bo', '/catering', '/catering/31', '/stores/sorell'],
  orderingHosts: ['sorell.orders.example.com'],
};

// ---------------------------------------------------------------------------
// The words (fbposter tests/test_generate.py and test_formats.py)
// ---------------------------------------------------------------------------

describe('word checks match fbposter', () => {
  it.each([
    'Gluten free and dairy-free options. Feel free to ask!',
    'Order at saigonexpress.com.au/menu or https://www.saigonexpress.com.au',
    'Since 2016. Christmas is 18 days away. 100 reasons to smile.',
    'Day off? Take off your shoes.',
  ])('leaves harmless words alone: %s', (text) => {
    expect(textWarnings(text, [])).toEqual([]);
  });

  it.each([
    ['Only $12.50 today', 'an offer or price you did not give: $12.50'],
    ['20% off everything', 'an offer or price you did not give: 20%'],
    ['Just 5 dollars', 'an offer or price you did not give: 5 dollars'],
    ['Get a free drink', 'an offer or price you did not give: free'],
    ['Half-price rolls', 'an offer or price'],
    ['Call 03 6234 5678', 'a phone number'],
    ['Open until 9pm', 'a time you did not give: 9pm'],
    ['See bit.ly and www.ubereats.com/x', 'another website: bit.ly, ubereats.com'],
    ['a'.repeat(901), 'The text is long'],
    ['#a #b #c #d #e #f', '6 hashtags'],
  ])('flags %s', (text, expected) => {
    const warnings = textWarnings(text, []);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(expected);
  });

  it('accepts what the owner asked for, and the words on the image count too', () => {
    expect(textWarnings('Hello', ['Now 20% off'])).not.toEqual([]);
    expect(textWarnings('Hello', ['Now 20% off'], '20% off banh mi this week')).toEqual([]);
    expect(textWarnings('Half-price rolls until 9pm', [], 'half price rolls, until 9 PM')).toEqual([]);
  });

  it.each([
    ['20% off', '10% off'],
    ['$1 rolls', '$12 rolls'],
    ['$12 rolls', '$1 rolls'],
    ['9pm', '8pm'],
  ])('flags %s when the owner asked for %s', (text, request) => {
    const warnings = textWarnings(text, [], request);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(text.split(' ')[0]);
  });

  it('checks links against the website and the stores', () => {
    expect(textWarnings('saigonexpress.com.au/menu/pho-bo and /vi/menu', [], '', SITE)).toEqual([]);
    expect(textWarnings('Order at sorell.orders.example.com', [], '', SITE)).toEqual([]);
    const [missing] = textWarnings('www.saigonexpress.com.au/menu/nope.', [], '', SITE);
    expect(missing).toMatch(/does not have: saigonexpress\.com\.au\/menu\/nope$/);
    expect(textWarnings('ubereats.com/saigon', [], '', SITE)[0]).toContain('another website: ubereats.com');
  });
});

const GOOD = 'Cold snap? Pho fixes that.\n\nOrder at saigonexpress.com.au/menu\n\n#SaigonExpress #Hobart';

describe('what a post that sells needs', () => {
  it.each([
    [GOOD, 'menu', []],
    ['Tag a friend who needs pho.\n\n#SaigonExpress #Pho', 'engage', []],
    [`${'Very '.repeat(20)}long first line\n\n${GOOD}`, 'menu', ['The first line is 115']],
    [`Saigon Express has pho.\n${GOOD}`, 'menu', ['starts with our name']],
    ['Pho is here.\n\nsaigonexpress.com.au/menu #SaigonExpress #Hobart', 'menu', ['ask people']],
    ['Order pho today. #SaigonExpress #Hobart', 'catering', ['no link']],
    ['Order pho at saigonexpress.com.au #SaigonExpress', 'menu', ['1 hashtags']],
    ['Order pho at saigonexpress.com.au #Pho #Hobart', 'menu', ['#SaigonExpress is missing']],
  ] as const)('%#', (caption, goal, expected) => {
    const warnings = captionWarnings(caption, goal);
    expect(warnings).toHaveLength(expected.length);
    expected.forEach((part, index) => expect(warnings[index]).toContain(part));
  });

  it('needs no link in the text of a link card', () => {
    expect(captionWarnings('Order today. #SaigonExpress #Hobart', 'menu', { linkCard: true })).toEqual([]);
  });

  it('spots the same text again', () => {
    expect(sameText('Pho  time!\n#Hobart', 'pho time! #hobart')).toBe(true);
    expect(sameText('Pho time!', 'Pho time?')).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Links, names and times
// ---------------------------------------------------------------------------

describe('links', () => {
  const pho = { kind: 'menu' as const, link: '/menu/pho-bo' };
  const platter = { kind: 'catering' as const, link: '/catering/31' };

  it('keeps a page of our website', () => {
    expect(linkFor({ wanted: '/menu/pho-bo', goal: 'menu', dishes: [], store: null, site: SITE })).toEqual({
      link: 'https://saigonexpress.com.au/menu/pho-bo',
      problems: [],
    });
  });

  it('replaces a made-up link with the main dish, the store or the goal page', () => {
    const made = linkFor({ wanted: 'https://saigonexpress.com.au/menu/made-up', goal: 'catering', dishes: [platter], store: null, site: SITE });
    expect(made.link).toBe('https://saigonexpress.com.au/catering/31');
    expect(made.problems[0]).toContain('is not a page of our website');
    const store = { ordering: 'https://sorell.orders.example.com', page: '/stores/sorell' };
    expect(linkFor({ wanted: '', goal: 'menu', dishes: [pho], store, site: SITE }).link).toBe('https://sorell.orders.example.com');
    expect(linkFor({ wanted: '', goal: 'visit', dishes: [pho], store, site: SITE }).link).toBe('https://saigonexpress.com.au/stores/sorell');
    expect(linkFor({ wanted: '', goal: 'menu', dishes: [pho], store: null, site: SITE }).link).toBe('https://saigonexpress.com.au/menu/pho-bo');
    expect(linkFor({ wanted: 'ubereats.com/x', goal: 'engage', dishes: [], store: null, site: SITE }).problems).toHaveLength(1);
  });

  it('tags only our own links for the statistics', () => {
    expect(tagged('https://saigonexpress.com.au/catering/31', 'auto-2026-12-07-platters', SITE)).toBe(
      'https://saigonexpress.com.au/catering/31?utm_source=facebook&utm_medium=social&utm_campaign=auto-2026-12-07-platters',
    );
    expect(tagged('https://saigonexpress.com.au/menu?utm_source=x&a=1', 'n', SITE)).toBe(
      'https://saigonexpress.com.au/menu?a=1&utm_source=facebook&utm_medium=social&utm_campaign=n',
    );
    expect(tagged('https://sorell.orders.example.com/', 'n', SITE)).toBe('https://sorell.orders.example.com/');
  });
});

describe('names and times', () => {
  // fbposter's tests run at this moment: 11 am on 7 December 2026 in Hobart.
  const NOW = new Date('2026-12-07T00:00:00Z');

  it('works in Hobart time, daylight saving included', () => {
    expect(hobartParts(NOW)).toMatchObject({ date: '2026-12-07', time: '11:00' });
    expect(fromHobart(2026, 12, 8, 10, 30).toISOString()).toBe('2026-12-07T23:30:00.000Z');
    expect(fromHobart(2026, 6, 8, 10, 30).toISOString()).toBe('2026-06-08T00:30:00.000Z');
  });

  it('accepts a suggested time from 30 minutes to 14 days ahead', () => {
    expect(suggestedTime('2026-12-08 10:30', NOW)?.toISOString()).toBe('2026-12-07T23:30:00.000Z');
    for (const text of ['2026-12-07 11:10', '2026-12-22 11:00', 'tomorrow', '']) expect(suggestedTime(text, NOW)).toBeNull();
  });

  it('checks the schedule window Meta accepts', () => {
    expect(scheduleIssue(new Date(NOW.getTime() - 1), NOW)).toContain('past');
    expect(scheduleIssue(new Date(NOW.getTime() + 5 * 60_000), NOW)).toContain('too soon');
    expect(scheduleIssue(new Date(NOW.getTime() + 31 * 86_400_000), NOW)).toContain('too far');
    expect(scheduleIssue(new Date(NOW.getTime() + 86_400_000), NOW)).toBeNull();
  });

  it('names a post like fbposter, never twice', () => {
    expect(slug('Phở bò for Đà Lạt weather!')).toBe('pho-bo-for-da-lat-weather');
    expect(slug('!!!')).toBe('post');
    expect(freeName('Cold snap pho', NOW, [])).toBe('auto-2026-12-07-cold-snap-pho');
    expect(freeName('Cold snap pho', NOW, ['auto-2026-12-07-cold-snap-pho'])).toBe('auto-2026-12-07-cold-snap-pho-2');
  });
});

// ---------------------------------------------------------------------------
// Planning and prompts
// ---------------------------------------------------------------------------

describe('planning', () => {
  const trend = (term: string, source: string, extra: Partial<Trend> = {}): Trend => ({
    term,
    source,
    region: 'Australia',
    volume: null,
    period: null,
    growth: null,
    growth_year: null,
    url: '',
    note: '',
    date: '2026-12-07',
    ...extra,
  });

  it('trims trends: no repeats, few per source', () => {
    const items = [
      ...Array.from({ length: 40 }, (_, index) => trend(`pho ${index}`, 'google_suggest')),
      trend('Pho 0', 'bing_suggest'),
    ];
    const kept = trimTrends(items);
    expect(kept.filter((item) => item.source === 'google_suggest').length).toBeLessThanOrEqual(25);
    expect(kept.filter((item) => item.term.toLowerCase() === 'pho 0')).toHaveLength(1);
  });

  it('lists what was posted lately, so it is not repeated', () => {
    const lines = usedLines({
      archive: [
        { id: '1_2', message: 'Pho weather is here', created_time: '2026-12-01T00:00:00Z', permalink: null, reactions: 3, comments: 0, shares: 0, photos: [] },
      ],
      posts: [],
      dishes: [],
      now: new Date('2026-12-07T00:00:00Z'),
    });
    expect(lines.join('\n')).toContain('Pho weather is here');
  });

  it('builds the drawing brief without the logo, and with what went wrong before', () => {
    const brief = drawingBrief({
      imageBrief: 'A steaming bowl of pho on a dark table',
      imageWords: ['Cold snap?', 'Pho fixes that'],
      corner: 'bottom-right',
      rejected: ['The noodles look like rice'],
    });
    expect(brief).toContain('A steaming bowl of pho');
    expect(brief).toContain('Cold snap?');
    expect(brief).toContain('The noodles look like rice');
  });

  it('reads only https event pages, and lets research fetch only them and the forecast', () => {
    const pages = eventPages('https://www.discovertasmania.com.au/events\nftp://x\nnot a page\nhttps://hobartcity.com.au/whats-on');
    expect(pages).toEqual(['https://www.discovertasmania.com.au/events', 'https://hobartcity.com.au/whats-on']);
    expect(fetchDomains(pages)).toEqual(expect.arrayContaining(['www.discovertasmania.com.au', 'hobartcity.com.au', 'www.bom.gov.au']));
  });

  it('keeps each old text once for the playbook', () => {
    const post = (id: string, message: string, reactions: number) => ({ id, message, created_time: null, reactions, comments: 0, shares: 0 });
    const chosen = playbookPosts([
      post('1', 'Pho is back on the menu this week', 2),
      post('2', 'Pho is back on the menu  this week', 9),
      post('3', 'short', 50),
    ]);
    expect(chosen.map((item) => item.id)).toEqual(['2']);
  });
});

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/** A tiny but valid-looking JPEG: SOI, APP0 (JFIF), DQT, SOS, some data, EOI. */
function fakeJpeg(): Uint8Array {
  const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
  const dqt = [0xff, 0xdb, 0x00, 0x04, 0x00, 0x01];
  const sos = [0xff, 0xda, 0x00, 0x04, 0x00, 0x00];
  return Uint8Array.from([0xff, 0xd8, ...app0, ...dqt, ...sos, 0x12, 0x34, 0x56, 0xff, 0xd9]);
}

describe('the AI label', () => {
  it('adds IPTC trainedAlgorithmicMedia once, after APP0, and keeps the image data', () => {
    const plain = fakeJpeg();
    expect(hasAiLabel(plain)).toBe(false);
    const labelled = withAiLabel(plain);
    expect(hasAiLabel(labelled)).toBe(true);
    expect(readXmp(labelled)).toContain('trainedAlgorithmicMedia');
    expect(AI_LABEL).toContain('Iptc4xmpExt:DigitalSourceType');
    const markers = jpegSegments(labelled).map((segment) => segment.marker);
    expect(markers.slice(0, 2)).toEqual([0xe0, 0xe1]);
    expect([...labelled.slice(-5)]).toEqual([0x12, 0x34, 0x56, 0xff, 0xd9]);
    // Labelling twice keeps one label.
    const twice = withAiLabel(labelled);
    expect(jpegSegments(twice).filter((segment) => segment.marker === 0xe1)).toHaveLength(1);
  });
});

function pattern(width: number, height: number): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      data[index] = (x * 7 + y * 3) % 256;
      data[index + 1] = (x * x + y * 5) % 256;
      data[index + 2] = (x * y * 11) % 256;
      data[index + 3] = 255;
    }
  }
  return data;
}

/** A smooth picture: a gradient with a bright spot, like a photo rather than noise. */
function smooth(width: number, height: number, flip = false): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const index = (y * width + x) * 4;
      const u = flip ? 1 - x / width : x / width;
      const v = y / height;
      const spot = Math.max(0, 1 - Math.hypot(u - 0.3, v - 0.6) * 3);
      data[index] = Math.round(40 + 180 * u + 30 * spot);
      data[index + 1] = Math.round(30 + 150 * v + 60 * spot);
      data[index + 2] = Math.round(90 + 120 * spot);
      data[index + 3] = 255;
    }
  }
  return data;
}

const cells = (thumbnail: string) => Uint8Array.from(Buffer.from(thumbnail, 'base64'));

describe('the picture fingerprint', () => {
  // look_at() from fbposter/src/fbposter/core/images.py (Pillow) on the same pixels.
  const PILLOW: Array<[number, number, string]> = [
    [37, 23, 'AgweMVB2mjdyp0mXVp9sigkYLkVpha1OjsZeomazhIYPIz5KZJS/SI3JZK11xn6AFi44UHOUtVuLy2u4d72NWhwwQVV4lMdZmYJww3fQeFkjN0paeaN4Yp+Fd6uHxn1nKT1TYIKjg2qkh32TiNlndjFIVGWIqoBuq5GDnonXYEg3QFVqjLFAcrCbiamY41cqPEhgd4m2R3ivnI2mlG9nLkJTYnWTvkSAtnmUp5x1ZzVJVWOBncVPf7xWmrKlU2c8UFtzgKKgWojJWKC4k19wQ1ZidYyniVaQx2mmgo9cekldbXeKrYlilMZzrI1jaH5RZHmHl7KJXo3ifLKYamZ5SA=='],
    [100, 64, 'FVV1i46CbGuAcnmFVH6Bdytngo2jf11qiYWIhVp4fo08d32Rmndhc4uVl3FrdoWeSYV0malVb4J0pJdsYYaDmlqXd5WfW3mLhJ6QZHCPiqJwonqjhWxygYyci113goe4dJqJnWtpbH2KjVhmdnOaj4ibmaBUdX2PmYpOeoaEpn6Wi6d+XneLg5CFW3B7kqh5p4eqdlx4k4affmt6iJaiW7Z8rl1jeHmJpGt8dJWFjk7CapVqcIeGoYtjimePlIhjh3uKXGt/lKuFW3l8oKJobE6Mam93fKCdbFlfiYOsZGNdlmBugYmJhm1nbZyNg2FybZBjdn2UlIJpd3yXm3logg=='],
    [16, 16, 'AAMHDBIZIis2QlBebn6QowQIDRMbIy04RFJgcIGTproIDRMbIy04RVJhcIF2iZ60CxIaIiw3RFFDU2R2iZ6zyg8XICo1QjJBUWJ0h3+VrMQTHCYyPi49TV5xZ3ySqaS9FyEtOSo5SVpPY3eNh6C51BsmM0EzQ1RJXXJrgpq0sTcfKzkrO01CVmtke5SQq8cwIjBAM0RXTmNcc4uIo6K/RyY2RjpNRFlSaYJ/mpm2t0EqO0xCVk5kX3d0j46rrc06LkA1SkJYUmtog4KgocEuUTJFPFFKYl54dnWTlLS4REo2SkJZU09pZ4SEhqaqzDxEOU9IYFxZdHR0k5aavcM0Wg=='],
    [1080, 1350, 'fn5/fn9/f35/fn9+f35/fn9/f3+Af4B/f3+Af4B/gH6AgYCBgIGAgYCBgIGAgX+Bfn5/fn9+f35/fn9+f35/fn9/f3+Af4B/f3+Af39/gH+AgICAf4GAgICBf4F/gX+Bfn5/fn9+f35/fn9+f35/fn+Af3+Af39/f39/f39/f3+AgICAf4CAgICAgIB/gX+Af35/fn9+f35/fn9+gH6Afn+Af39/gH+Af4B/gH+Af4B/gICAf4CAgICAgIB/gH+Af35/fn9+f35/fn9+gH6AfoCAf4B/gH+Af4B/gH+Af4B/f4B/f3+Af39/f39/f39/f35/fn9+f35/fn9+gH6Afg=='],
  ];

  it.each(PILLOW)('matches Pillow at %ix%i (within rounding)', (width, height, expected) => {
    const look = lookFromRgba(pattern(width, height), width, height);
    const ours = cells(look.thumbnail);
    const theirs = cells(expected);
    expect(ours).toHaveLength(CELLS * CELLS);
    const worst = Math.max(...[...ours].map((value, index) => Math.abs(value - theirs[index])));
    expect(worst).toBeLessThanOrEqual(1);
    expect(sameLook(look, { thumbnail: expected, width, height })).toBe(true);
  });

  it('knows a resized copy, and tells different pictures apart', () => {
    const big = lookFromRgba(smooth(100, 64), 100, 64);
    // The same picture at half the size: each 2x2 block averaged.
    const small = new Uint8Array(50 * 32 * 4);
    const source = smooth(100, 64);
    for (let y = 0; y < 32; y++) {
      for (let x = 0; x < 50; x++) {
        for (let channel = 0; channel < 4; channel++) {
          const at = (dy: number, dx: number) => source[((y * 2 + dy) * 100 + x * 2 + dx) * 4 + channel];
          small[(y * 50 + x) * 4 + channel] = Math.round((at(0, 0) + at(0, 1) + at(1, 0) + at(1, 1)) / 4);
        }
      }
    }
    expect(sameLook(big, lookFromRgba(small, 50, 32))).toBe(true);
    expect(sameLook(big, lookFromRgba(smooth(64, 100), 64, 100))).toBe(false);
    expect(sameLook(big, lookFromRgba(smooth(100, 64, true), 100, 64))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Tools
// ---------------------------------------------------------------------------

describe('Facebook tool definitions', () => {
  it('sends a valid JSON schema for every tool', () => {
    const tools = buildFacebookTools();
    expect(tools).toHaveLength(FACEBOOK_TOOL_SPECS.length);
    expect(new Set(tools.map((tool) => tool.name)).size).toBe(tools.length);
    for (const tool of tools) {
      expect(tool.input_schema.type).toBe('object');
      expect(tool.input_schema).not.toHaveProperty('$schema');
      expect(tool.eager_input_streaming).toBe(true);
    }
  });

  it('has no tool that publishes, schedules or deletes on Facebook', () => {
    const names = FACEBOOK_TOOL_SPECS.map((spec) => spec.name);
    expect(names.some((name) => /publish|schedule|delete|post_to/i.test(name))).toBe(false);
    // Paid and writing tools run one at a time.
    for (const name of ['research_web', 'draw_post_image', 'compose_photo_image', 'save_post_draft', 'update_post_draft', 'reject_post_draft']) {
      expect(FACEBOOK_TOOL_SPECS.find((spec) => spec.name === name)?.write).toBe(true);
    }
  });

  it('checks inputs before a tool runs', () => {
    const draft = savePostDraftInput.parse({
      topic: 'Cold snap pho',
      trend: 'Cold weekend',
      why: 'It is cold.',
      format: 'ai',
      goal: 'menu',
      caption: GOOD,
      image_ids: ['img-1'],
      summary: 'A pho post for the cold weekend',
    });
    expect(draft).toMatchObject({ store: '', product_ids: [], alt_openings: [], link: '' });
    expect(savePostDraftInput.safeParse({ ...draft, image_ids: ['https://example.com/x.jpg'] }).success).toBe(false);
    expect(savePostDraftInput.safeParse({ ...draft, format: 'video' }).success).toBe(false);
    expect(drawPostImageInput.safeParse({}).success).toBe(false);
  });

  it('never imports the client that publishes', () => {
    const folder = path.join(__dirname, '..', 'admin', 'src', 'lib', 'ai', 'scopes', 'facebook');
    for (const file of fs.readdirSync(folder)) {
      const text = fs.readFileSync(path.join(folder, file), 'utf8');
      // Imports only: the comments may name the file they must not use.
      expect(text, file).not.toMatch(/(?:from|import\()\s*['"][^'"]*page-api['"]/);
      expect(text, file).not.toMatch(/['"]facebook-page['"]/);
    }
  });

  it('reaches the facebook-page function only for the sitemap', () => {
    const readApi = fs.readFileSync(path.join(__dirname, '..', 'admin', 'src', 'lib', 'facebook', 'read-api.ts'), 'utf8');
    expect([...readApi.matchAll(/action: '([a-z-]+)'/g)].map((match) => match[1])).toEqual(['sitemap', 'collect']);
    expect(readApi).not.toMatch(/(?:from|import\()\s*['"][^'"]*page-api['"]/);
  });
});
