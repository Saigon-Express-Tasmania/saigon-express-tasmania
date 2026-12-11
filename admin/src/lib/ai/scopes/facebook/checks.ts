/**
 * The checks fbposter makes on a post's words and link, ported from
 * fbposter/src/fbposter/core/generate.py (text_warnings, caption_warnings, _link_for, _allowed,
 * _absolute, _tagged, _suggested_time, _slug, _free_name) and shop.py (allows). Keep the two in
 * step: the same regexes, limits and messages.
 *
 * Pure module with no `@/` imports, so tests can load it directly.
 */

export const OUR_SITE = 'saigonexpress.com.au';
export const DEFAULT_SITE = `https://${OUR_SITE}`;
export const PREFIX = 'auto-';
export const HOBART = 'Australia/Hobart';
// The pages every post may link to, when the website's own list cannot be read.
export const BASIC_PAGES = ['/', '/menu', '/catering', '/stores', '/promotions', '/get-the-app'];

export const FORMATS = ['ai', 'photo', 'photos', 'link'] as const;
export type PostFormat = (typeof FORMATS)[number];
export const GOALS = ['menu', 'catering', 'app', 'visit', 'engage'] as const;
export type Goal = (typeof GOALS)[number];
export const CORNERS = ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const;
export type Corner = (typeof CORNERS)[number];
export const SHAPES = ['square', 'portrait'] as const;
export type Shape = (typeof SHAPES)[number];

export const MAX_PHOTOS = 5;
export const MAX_TRIES = 3;
export const MAX_CAPTION = 900;
export const MAX_HASHTAGS = 5;
export const MIN_HASHTAGS = 2;
export const FIRST_LINE = 80;
export const MAX_PAGES = 60;

export const GOAL_PAGES: Record<Goal, string> = {
  menu: '/menu',
  catering: '/catering',
  app: '/get-the-app',
  visit: '/stores',
  engage: '',
};

export const GOAL_TEXT: Record<Goal, string> = {
  menu:
    "get people to order food from the menu. Menu orders are placed on each store's own ordering site, which our dish and store pages link to",
  catering: 'get catering orders for offices, parties and events. They are ordered and paid for on our website',
  app: 'get people to download our app, from saigonexpress.com.au/get-the-app',
  visit: 'bring people into a store',
  engage: 'get comments, tags and shares. It needs no link',
};

/** What the checks know about the website: its address, its pages and the stores' ordering sites. */
export type SiteInfo = {
  /** https://saigonexpress.com.au, no trailing slash. */
  site: string;
  /** Every English page in sitemap.xml, such as /menu/pho-bo. Empty: the sitemap was not read. */
  pages: string[];
  /** The hosts of the stores' own ordering sites. */
  orderingHosts: string[];
};

export type LinkDish = { kind: 'menu' | 'catering'; link: string };
export type LinkStore = { ordering: string; page: string };

function parseUrl(address: string): URL | null {
  try {
    return new URL(address);
  } catch {
    return null;
  }
}

export function siteHosts(site: string): Set<string> {
  const bare = (parseUrl(site)?.hostname ?? OUR_SITE).toLowerCase().replace(/^www\./, '');
  return new Set([bare, `www.${bare}`]);
}

/** Whether a post may send people to this address (shop.py ShopData.allows). */
export function allows(site: SiteInfo, address: string): boolean {
  const url = parseUrl(address.includes('://') ? address : `https://${address}`);
  if (!url || !['https:', 'http:'].includes(url.protocol)) return false;
  const host = url.hostname.toLowerCase();
  if (site.orderingHosts.map((item) => item.toLowerCase()).includes(host)) return true;
  if (!siteHosts(site.site).has(host)) return false;
  let path = url.pathname.replace(/\/+$/, '') || '/';
  if (path === '/vi' || path.startsWith('/vi/')) path = path.slice(3) || '/';
  return !site.pages.length || site.pages.includes(path);
}

export function absolute(address: string, site: SiteInfo | null): string {
  const base = site?.site ?? DEFAULT_SITE;
  if (address.startsWith('/')) return `${base}${address}`;
  if (!address.includes('://')) return `https://${address}`;
  return address;
}

/** generate.py _allowed: with no site information, only the basic pages and dish/store pages. */
export function allowedLink(address: string, site: SiteInfo | null): boolean {
  if (site) return allows(site, address);
  const url = parseUrl(address);
  if (!url) return false;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return (
    url.hostname.toLowerCase().replace(/^www\./, '') === OUR_SITE &&
    (BASIC_PAGES.includes(path) || ['/menu/', '/catering/', '/stores/'].some((prefix) => path.startsWith(prefix)))
  );
}

/** The address the post sends people to, checked against the website's own list. */
export function linkFor(options: {
  wanted: string;
  goal: Goal;
  dishes: LinkDish[];
  store: LinkStore | null;
  site: SiteInfo | null;
}): { link: string; problems: string[] } {
  const { goal, dishes, store, site } = options;
  const wanted = options.wanted.trim();
  if (wanted) {
    const address = absolute(wanted, site);
    if (allowedLink(address, site)) return { link: address, problems: [] };
  }
  let fallback: string;
  if (goal === 'menu' && store?.ordering) fallback = store.ordering;
  // A menu or catering post goes to its main dish's own page.
  else if (dishes.length && goal === dishes[0].kind) fallback = dishes[0].link;
  else if (goal === 'visit' && store?.page) fallback = store.page;
  else fallback = GOAL_PAGES[goal] ?? '';
  fallback = fallback ? absolute(fallback, site) : '';
  if (!wanted) return { link: fallback, problems: [] };
  const instead = fallback ? `; ${fallback} is kept instead` : '';
  return { link: fallback, problems: [`The link ${wanted} is not a page of our website${instead}.`] };
}

/** The address with tags that tell the website's statistics this came from the post. */
export function tagged(address: string, name: string, site: SiteInfo | null): string {
  const url = parseUrl(address);
  if (!url) return address;
  const ours = site ? siteHosts(site.site) : new Set([OUR_SITE, `www.${OUR_SITE}`]);
  if (!ours.has(url.hostname.toLowerCase())) return address;
  const kept = [...url.searchParams.entries()].filter(([key]) => !key.startsWith('utm_'));
  const query = new URLSearchParams([
    ...kept,
    ['utm_source', 'facebook'],
    ['utm_medium', 'social'],
    ['utm_campaign', name],
  ]);
  url.search = query.toString();
  return url.toString();
}

// ---------------------------------------------------------------------------
// The words
// ---------------------------------------------------------------------------

// Words that promise something. "Gluten free" and "feel free" do not.
const OFFER_SOURCE =
  String.raw`\$\s?\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s?(?:%|per ?cent\b)|(?:\b\d+ )?\bdollars?\b` +
  String.raw`|\bdiscount|\bhalf[- ]price\b|\bgiveaway\b` +
  String.raw`|\b(?:\d+|half) off\b|\b(?:two|2) for (?:one|1)\b|\bvoucher|\bcoupon` +
  String.raw`|(?<!gluten[- ])(?<!dairy[- ])(?<!nut[- ])(?<!egg[- ])(?<!meat[- ])(?<!sugar[- ])` +
  String.raw`(?<!feel )(?<!guilt[- ])\bfree\b`;
const PHONE_SOURCE = String.raw`(?:\+61|\b0)[ \d()-]{8,}\d|\b1[38]00[ \d]{4,}\d`;
const HOURS_SOURCE = String.raw`\b\d{1,2}(?:[:.]\d\d)?\s?(?:am|pm)\b`;
const LINK_SOURCE =
  String.raw`(?:https?:\/\/)?(?:www\.)?((?:[a-z0-9-]+\.)+(?:com|net|org|au|io|co|app|me|ly|shop|vn))\b` +
  String.raw`(\/[^\s<>()\[\]"']*)?`;
// What a post asks people to do.
const INVITATION =
  /\b(?:order|book|visit|download|grab|try|tap|pop in|come (?:in|by|down|and)|drop (?:in|by)|swing by|head (?:in|to|down)|find us|see you|get (?:the app|yours)|treat yourself|tell us|tag|share|comment|pick up|pre-?order|catering|enquire|feed (?:the|your))/i;
const HASHTAG = /(?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+/gu;

const offerPattern = () => new RegExp(OFFER_SOURCE, 'gi');
const phonePattern = () => new RegExp(PHONE_SOURCE, 'g');
const hoursPattern = () => new RegExp(HOURS_SOURCE, 'gi');
const linkPattern = (flags = 'gi') => new RegExp(LINK_SOURCE, flags);

/** The same for "Half-price" and "half price", or "9 PM" and "9pm". */
export function plain(text: string): string {
  return text.toLowerCase().replace(/[\s()-]+/g, '');
}

export function hashtags(caption: string): string[] {
  return caption.match(HASHTAG) ?? [];
}

/** What the owner should check in the words. Anything the request itself says is fine. */
export function textWarnings(caption: string, imageWords: string[], request = '', site: SiteInfo | null = null): string[] {
  const warnings: string[] = [];
  const text = `${caption}\n${imageWords.join(' ')}`;
  for (const [pattern, kind] of [
    [offerPattern, 'an offer or price'],
    [phonePattern, 'a phone number'],
    [hoursPattern, 'a time'],
  ] as const) {
    // Whole amounts are compared: 20% is not covered by a request for 10% or 120%.
    const asked = new Set([...request.matchAll(pattern())].map((match) => plain(match[0])));
    const found = [...new Set([...text.matchAll(pattern())].map((match) => match[0].trim()))];
    const fresh = found.filter((item) => !asked.has(plain(item)));
    if (fresh.length) warnings.push(`The text mentions ${kind} you did not give: ${fresh.join(', ')}`);
  }
  const others = new Set<string>();
  const missing: string[] = [];
  const ordering = new Set((site?.orderingHosts ?? []).map((host) => host.toLowerCase().replace(/^www\./, '')));
  for (const match of text.matchAll(linkPattern())) {
    const host = match[1].toLowerCase();
    const path = (match[2] ?? '').replace(/[.,;:!?]+$/, '');
    if (`.${host}`.endsWith(`.${OUR_SITE}`)) {
      if (site && path && !allows(site, `https://${host}${path}`)) missing.push(`${host}${path}`);
    } else if (!site || !ordering.has(host.replace(/^www\./, ''))) {
      others.add(host);
    }
  }
  if (others.size) warnings.push(`The text links to another website: ${[...others].sort().join(', ')}`);
  if (missing.length) warnings.push(`The text links to a page our website does not have: ${missing.join(', ')}`);
  if (caption.length > MAX_CAPTION) warnings.push(`The text is long: ${caption.length} characters.`);
  const count = hashtags(caption).length;
  if (count > MAX_HASHTAGS) warnings.push(`The text has ${count} hashtags.`);
  return warnings;
}

/** Whether the text does what the brief asks of a post that should bring in orders. */
export function captionWarnings(caption: string, goal: Goal, options: { linkCard?: boolean } = {}): string[] {
  const warnings: string[] = [];
  const first = caption.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? '';
  if (first.length > FIRST_LINE) {
    warnings.push(`The first line is ${first.length} characters. Facebook may cut it; most people read nothing else.`);
  }
  if (/^\W*saigon express\b/i.test(first)) {
    warnings.push('The text starts with our name. Start with the idea or the food instead.');
  }
  if (goal !== 'engage' && !INVITATION.test(caption)) {
    warnings.push('The text does not ask people to do anything, such as order or visit.');
  }
  if (['menu', 'catering', 'app', 'visit'].includes(goal) && !options.linkCard && !linkPattern('i').test(caption)) {
    warnings.push('The text has no link to where people can order.');
  }
  const tags = hashtags(caption).map((tag) => tag.toLowerCase());
  if (tags.length < MIN_HASHTAGS) warnings.push(`The text has ${tags.length} hashtags; the brief asks for 2 to 4.`);
  if (tags.length && !tags.includes('#saigonexpress')) warnings.push('#SaigonExpress is missing from the hashtags.');
  return warnings;
}

/** Not in fbposter: a draft must not have the same text as one already waiting or published. */
export function sameText(a: string, b: string): boolean {
  const squash = (text: string) => text.split(/\s+/).filter(Boolean).join(' ').toLowerCase();
  return squash(a) === squash(b);
}

// ---------------------------------------------------------------------------
// Names and times
// ---------------------------------------------------------------------------

export function slug(text: string): string {
  const ascii = text
    .toLowerCase()
    .replace(/đ/g, 'd')
    .normalize('NFKD')
    // Drop everything that is not ASCII (as Python's encode("ascii", "ignore")).
    .replace(/[\u0080-\uffff]/g, '');
  return ascii.replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '') || 'post';
}

/** A name no other post has: auto-YYYY-MM-DD-<slug>[-n]. It is also the link's utm_campaign. */
export function freeName(topic: string, now: Date, taken: Iterable<string>): string {
  const used = new Set(taken);
  const base = `${PREFIX}${hobartParts(now).date}-${slug(topic)}`;
  for (let number = 1; number < 1000; number++) {
    const name = number === 1 ? base : `${base}-${number}`;
    if (!used.has(name)) return name;
  }
  throw new Error(`There are too many posts named ${base}.`);
}

export type HobartParts = { date: string; time: string; year: number; month: number; day: number; hour: number; minute: number; weekday: string };

/** A moment as Hobart sees it. */
export function hobartParts(moment: Date): HobartParts {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-AU', {
      timeZone: HOBART,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'long',
      hourCycle: 'h23',
    })
      .formatToParts(moment)
      .map((part) => [part.type, part.value]),
  );
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const pad = (value: number) => String(value).padStart(2, '0');
  return {
    date: `${year}-${pad(month)}-${pad(day)}`,
    time: `${pad(hour)}:${pad(minute)}`,
    year,
    month,
    day,
    hour,
    minute,
    weekday: parts.weekday,
  };
}

/** "Thursday 10 December 2026" (trends.py long_date). */
export function longDate(moment: Date): string {
  const parts = hobartParts(moment);
  const month = new Intl.DateTimeFormat('en-AU', { timeZone: HOBART, month: 'long' }).format(moment);
  return `${parts.weekday} ${parts.day} ${month} ${parts.year}`;
}

export function season(moment: Date): string {
  const seasons = ['summer', 'autumn', 'winter', 'spring'];
  return `${seasons[Math.floor((hobartParts(moment).month % 12) / 3)]} in Tasmania`;
}

/** A Hobart wall-clock time as an instant. */
export function fromHobart(year: number, month: number, day: number, hour: number, minute: number): Date {
  const wanted = Date.UTC(year, month - 1, day, hour, minute);
  let guess = wanted;
  // Two rounds settle the offset, daylight saving included.
  for (let round = 0; round < 2; round++) {
    const seen = hobartParts(new Date(guess));
    const shown = Date.UTC(seen.year, seen.month - 1, seen.day, seen.hour, seen.minute);
    guess += wanted - shown;
  }
  return new Date(guess);
}

/** "YYYY-MM-DD HH:MM" Hobart time, if it is 30 minutes to 14 days from now. */
export function suggestedTime(text: string, now: Date): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(text.trim());
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const moment = fromHobart(year, month, day, hour, minute);
  const ahead = moment.getTime() - now.getTime();
  return ahead >= 30 * 60_000 && ahead <= 14 * 86_400_000 ? moment : null;
}

export const MIN_SCHEDULE_AHEAD_MS = 10 * 60 * 1000;
export const MAX_SCHEDULE_AHEAD_MS = 30 * 24 * 60 * 60 * 1000;

/** Why Meta would refuse this publish time (the facebook-page function checks it again). */
export function scheduleIssue(schedule: Date, now: Date): string | null {
  const ahead = schedule.getTime() - now.getTime();
  if (ahead <= 0) return 'The schedule is in the past.';
  if (ahead < MIN_SCHEDULE_AHEAD_MS) return "The schedule is too soon. Meta needs at least 10 minutes' notice.";
  if (ahead > MAX_SCHEDULE_AHEAD_MS) return 'The schedule is too far ahead. Meta accepts up to 30 days.';
  return null;
}

/** One block of the planning question. A closing tag inside the text must not end it early. */
export function block(name: string, text: string): string {
  const cleaned = text.replace(new RegExp(`</?${name}>`, 'g'), '').trim();
  return `<${name}>\n${cleaned || '(none)'}\n</${name}>`;
}

export function short(text: string, length = 160): string {
  const squashed = text.split(/\s+/).filter(Boolean).join(' ');
  return squashed.length <= length ? squashed : `${squashed.slice(0, length - 1)}…`;
}
