/**
 * What fbposter's planner sees, built the same way: a port of generate.py _question, _task,
 * _menu_text, _allowed_pages, _choices, _used and _owner_edits, shop.py (Dish.line, Store.line,
 * Promotion.line, find_store, _match_store_pages) and trends.py (Trend.line, trim_trends).
 * Keep the two in step.
 *
 * Pure module with no `@/` imports, so tests can load it directly.
 */
import {
  BASIC_PAGES,
  block,
  GOAL_TEXT,
  type Goal,
  hobartParts,
  longDate,
  MAX_PAGES,
  MAX_PHOTOS,
  OUR_SITE,
  type PostFormat,
  season,
  type Shape,
  short,
  type SiteInfo,
} from './checks';
import type { Look } from './look';
import type { Description } from './prompts';

export const MAX_SEEDS = 150;
export const MAX_MENU = 200;
export const MAX_CATERING = 30;
export const MAX_OWNER_EDITS = 5;
export const MAX_PER_SOURCE = 25;
export const MAX_USED = 150;
const DAY = 86_400_000;

// ---------------------------------------------------------------------------
// The shop
// ---------------------------------------------------------------------------

export type Dish = {
  id: number;
  kind: 'menu' | 'catering';
  name: string;
  category: string;
  popular: boolean;
  /** The largest photo, https only. Empty: none. */
  photo: string;
  /** Its page on our site, such as /menu/pho-bo. */
  link: string;
  sold_30: number | null;
  sold_90: number | null;
  requested_90: number | null;
};

export type Store = { id: number; name: string; suburb: string; ordering: string; page: string };

export type Promotion = {
  id: number;
  title: string;
  label: string;
  about: string;
  link: string;
  starts_at: string | null;
  expires_at: string | null;
};

const squash = (text: string) => text.split(/\s+/).filter(Boolean).join(' ');

/** id | name | category | popular | sales | photo | page */
export function dishLine(dish: Dish): string {
  const parts = [String(dish.id), dish.name, dish.category || '-'];
  if (dish.popular) parts.push('popular');
  if (dish.sold_90 != null) {
    parts.push(`sold ${dish.sold_30 ?? 0} in 30 days, ${dish.sold_90} in 90`);
    if (dish.requested_90) parts.push(`${dish.requested_90} more asked for`);
  }
  parts.push(dish.photo ? 'has photo' : 'no photo', dish.link);
  return parts.map(squash).join(' | ');
}

export function storeLine(store: Store): string {
  return [store.name, store.suburb, store.page, store.ordering && `orders: ${store.ordering}`].filter(Boolean).join(' | ');
}

export function promotionLine(promotion: Promotion): string {
  const parts = [promotion.title, promotion.label, promotion.about];
  if (promotion.expires_at) parts.push(`ends ${promotion.expires_at.slice(0, 10)}`);
  parts.push(promotion.link);
  return parts.filter(Boolean).map(squash).join(' | ');
}

export function promotionLive(promotion: Promotion, now: Date): boolean {
  if (promotion.starts_at && new Date(promotion.starts_at) > now) return false;
  return !(promotion.expires_at && new Date(promotion.expires_at) <= now);
}

/** The largest of the sizes the website keeps, else the single address. https only. */
export function photoAddress(sizes: unknown, single: unknown): string {
  const https = (url: string) => (url.startsWith('https://') ? url : '');
  if (sizes && typeof sizes === 'object' && !Array.isArray(sizes)) {
    const widths = Object.entries(sizes as Record<string, unknown>)
      .filter(([width, url]) => /^[0-9]{1,5}$/.test(width) && typeof url === 'string' && url.trim())
      .map(([width, url]) => [Number(width), String(url).trim()] as const)
      .sort((a, b) => a[0] - b[0]);
    if (widths.length) return https(widths[widths.length - 1][1]);
  }
  return https(typeof single === 'string' ? single.trim() : '');
}

const NAME_NOISE = new Set(['sge', 'saigon', 'express', 'the', 'and', 'store', 'restaurant']);
const words = (text: string) => new Set(text.toLowerCase().match(/[a-z0-9]+/g) ?? []);
const storeWords = (store: Store) => new Set([...words(store.name)].filter((word) => !NAME_NOISE.has(word)));
const isSubset = (small: Set<string>, big: Set<string>) => [...small].every((item) => big.has(item));
const sameSet = (a: Set<string>, b: Set<string>) => a.size === b.size && isSubset(a, b);

/** The stores this name could mean: by id, by name, by name without "SGE", or by suburb. */
export function findStore(stores: Store[], name: string): Store[] {
  const wanted = new Set([...words(name)].filter((word) => !NAME_NOISE.has(word)));
  const sameId = stores.filter((store) => name.trim() === String(store.id));
  if (sameId.length) return sameId;
  if (!wanted.size) return [];
  const exact = stores.filter((store) => sameSet(storeWords(store), wanted));
  if (exact.length) return exact;
  return stores.filter((store) => isSubset(wanted, storeWords(store)) || isSubset(wanted, words(store.suburb)));
}

/**
 * Gives each store its /stores/... page. The page names cannot be made from the store names, so
 * each store gets the page whose name shares the most words with it.
 */
export function matchStorePages(stores: Store[], pages: string[]): void {
  const candidates = pages.filter((page) => page.startsWith('/stores/'));
  const pairs: Array<[number, number, number, string]> = [];
  for (const store of stores) {
    const own = storeWords(store);
    for (const page of candidates) {
      const pageWords = words(page.slice('/stores/'.length).replace(/-/g, ' '));
      const shared = [...own].filter((word) => pageWords.has(word)).length;
      if (shared) pairs.push([shared, -[...pageWords].filter((word) => !own.has(word)).length, store.id, page]);
    }
  }
  // Python sorts the tuples in reverse: most shared words, fewest extra, then the larger id and page.
  pairs.sort((a, b) => b[0] - a[0] || b[1] - a[1] || b[2] - a[2] || (b[3] > a[3] ? 1 : b[3] < a[3] ? -1 : 0));
  const takenStores = new Set<number>();
  const takenPages = new Set<string>();
  for (const [, , storeId, page] of pairs) {
    if (takenStores.has(storeId) || takenPages.has(page)) continue;
    takenStores.add(storeId);
    takenPages.add(page);
    const store = stores.find((item) => item.id === storeId);
    if (store) store.page = page;
  }
}

/** The menu for Claude: every menu item, then the best-selling catering packs. */
export function menuText(dishes: Dish[], ordersCounted: number | null): string {
  if (!dishes.length) return '';
  const menu = dishes.filter((dish) => dish.kind === 'menu').slice(0, MAX_MENU);
  const best = dishes
    .filter((dish) => dish.kind === 'catering')
    .map((dish, index) => ({ dish, index }))
    .sort((a, b) => (b.dish.sold_90 ?? 0) - (a.dish.sold_90 ?? 0) || Number(b.dish.popular) - Number(a.dish.popular) || a.index - b.index)
    .slice(0, MAX_CATERING)
    .map(({ dish }) => dish);
  const lines = ['id | name | category | popular | sales | photo | page', ...menu.map(dishLine)];
  if (best.length) lines.push('', 'Catering packs, best sellers first:', ...best.map(dishLine));
  if (ordersCounted == null) lines.push('', 'Sales figures are not known.');
  return lines.join('\n');
}

/** The pages worth linking to, other than each dish's own. */
export function allowedPages(site: SiteInfo | null): string[] {
  if (!site || !site.pages.length) return BASIC_PAGES.map((path) => `${OUR_SITE}${path}`.replace(/\/$/, ''));
  let host = OUR_SITE;
  try {
    host = new URL(site.site).hostname || OUR_SITE;
  } catch {
    // keep our own
  }
  return site.pages
    .filter((path) => !['/menu/', '/catering/', '/member', '/checkout', '/cart'].some((prefix) => path.startsWith(prefix)))
    .slice(0, MAX_PAGES)
    .map((path) => `${host}${path}`.replace(/\/$/, ''));
}

// ---------------------------------------------------------------------------
// Trends
// ---------------------------------------------------------------------------

export type Trend = {
  term: string;
  source: string;
  region: string;
  volume: number | null;
  period: string | null;
  growth: number | null;
  growth_year: number | null;
  url: string;
  note: string;
  date: string;
};

const signed = (value: number) => `${value >= 0 ? '+' : ''}${Math.round(value)}%`;

export function trendLine(trend: Trend): string {
  const parts = [trend.term, trend.region];
  if (trend.volume != null) parts.push(trend.period ? `${Math.round(trend.volume)} per ${trend.period}` : '');
  if (trend.growth != null) parts.push(signed(trend.growth));
  if (trend.growth_year != null) parts.push(`${signed(trend.growth_year)} on last year`);
  parts.push(trend.note);
  return parts.filter(Boolean).map(squash).join(' | ');
}

/**
 * What is worth Claude's attention: no general news lists, no repeats, the best first.
 * Wikipedia's list of the pages most read in Australia is mostly news, deaths and sport, so only
 * its food and holiday pages stay. Google and Bing suggest many of the same searches.
 */
export function trimTrends(items: Trend[]): Trend[] {
  const kept: Trend[] = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.source === 'wikipedia' && item.region === 'AU') continue;
    const key = squash(item.term.toLowerCase());
    if (item.source.endsWith('_suggest')) {
      if (seen.has(key)) continue;
      seen.add(key);
    }
    kept.push(item);
  }
  const bySource = new Map<string, Trend[]>();
  for (const item of kept) bySource.set(item.source, [...(bySource.get(item.source) ?? []), item]);
  const result: Trend[] = [];
  for (const group of bySource.values()) {
    // Measured ones first, by how much they grow, then in the tool's own order.
    const ranked = group
      .map((item, index) => ({ item, index }))
      .sort(
        (a, b) =>
          Number(a.item.growth == null && a.item.volume == null) - Number(b.item.growth == null && b.item.volume == null) ||
          (b.item.growth ?? 0) - (a.item.growth ?? 0) ||
          (b.item.volume ?? 0) - (a.item.volume ?? 0) ||
          a.index - b.index,
      );
    result.push(...ranked.slice(0, MAX_PER_SOURCE).map(({ item }) => item));
  }
  return result;
}

export function trendsText(trends: Trend[]): string {
  const sources = [...new Set(trends.map((trend) => trend.source))];
  return sources
    .map((source) => `${source}:\n${trends.filter((trend) => trend.source === source).map((trend) => `- ${trendLine(trend)}`).join('\n')}`)
    .join('\n\n');
}

// ---------------------------------------------------------------------------
// Seed pictures and old posts
// ---------------------------------------------------------------------------

export type ArchivePost = {
  id: string;
  message: string;
  created_time: string | null;
  permalink: string | null;
  reactions: number;
  comments: number;
  shares: number;
  photos: string[];
};

export type SeedRow = {
  id: string;
  photo_ids: string[];
  image_url: string | null;
  image_path: string | null;
  width: number | null;
  height: number | null;
  look: Look | null;
  description: Description | null;
  skipped: string | null;
};

export type Seed = SeedRow & { description: Description; reactions: number; last_posted: string | null };

/** Described pictures with how their posts did (the most reactions, the last time posted). */
export function seedsWithReactions(rows: SeedRow[], archive: ArchivePost[]): Seed[] {
  const byPhoto = new Map<string, ArchivePost[]>();
  for (const post of archive) for (const photo of post.photos) byPhoto.set(photo, [...(byPhoto.get(photo) ?? []), post]);
  return rows
    .filter((row): row is SeedRow & { description: Description } => Boolean(row.description) && !row.skipped)
    .map((row) => {
      const posts = row.photo_ids.flatMap((photo) => byPhoto.get(photo) ?? []);
      const times = posts.map((post) => post.created_time).filter((time): time is string => Boolean(time)).sort();
      return {
        ...row,
        reactions: posts.reduce((most, post) => Math.max(most, post.reactions), 0),
        last_posted: times.length ? times[times.length - 1] : null,
      };
    });
}

/** The pictures Claude may pick: the best liked and most recent of each kind. People never; nor any without an image. */
export function choices(seeds: Seed[]): { dishes: Seed[]; styles: Seed[] } {
  const usable = seeds.filter((seed) => seed.image_url && !seed.description.has_people);
  const ranked = [...usable].sort(
    (a, b) => b.reactions - a.reactions || (b.last_posted ?? '').localeCompare(a.last_posted ?? ''),
  );
  return {
    dishes: ranked.filter((seed) => seed.description.good_dish && seed.description.dishes.length).slice(0, MAX_SEEDS),
    styles: ranked.filter((seed) => seed.description.good_style).slice(0, MAX_SEEDS),
  };
}

export function dishPictureLine(seed: Seed): string {
  return `${seed.id} | ${seed.description.dishes.join(', ')} | ${seed.description.shows}`;
}

export function stylePictureLine(seed: Seed): string {
  const description = seed.description;
  return (
    `${seed.id} | ${description.layout} | ${description.colours.join(', ')} | ${description.mood}` +
    (description.occasion ? ` | ${description.occasion}` : '') +
    (seed.reactions ? ` | ${seed.reactions} reactions` : '')
  );
}

// ---------------------------------------------------------------------------
// Our own posts
// ---------------------------------------------------------------------------

export type Generated = {
  topic?: string;
  trend?: string;
  trend_source?: string;
  why?: string;
  request?: string;
  format?: string;
  goal?: string;
  store?: string;
  product_ids?: number[];
  link?: string;
  caption?: string;
  alt_openings?: string[];
  suggested_time?: string | null;
  image_words?: string[];
  image_brief?: string;
  dish_pictures?: string[];
  style_pictures?: string[];
  tries?: number;
  warnings?: string[];
  usd?: number;
  claude_model?: string;
  image_model?: string;
};

export type PostRow = {
  id: string;
  name: string;
  status: string;
  post_type: string;
  caption: string;
  link: string | null;
  images: Array<{ url: string; path?: string; sha256?: string; look?: Look; width?: number; height?: number; made_by_ai?: boolean }>;
  schedule_at: string | null;
  generated: Generated | null;
  origin: string;
  conversation_id?: string | null;
  reject_reason: string | null;
  rejected_at: string | null;
  fb_post_id: string | null;
  permalink: string | null;
  published_at: string | null;
  published_caption: string | null;
  created_at: string;
  updated_at: string;
};

/** "05 Dec", Hobart time. */
export function dayMonth(moment: Date): string {
  const parts = hobartParts(moment);
  const month = new Intl.DateTimeFormat('en-AU', { timeZone: 'Australia/Hobart', month: 'short' }).format(moment);
  return `${String(parts.day).padStart(2, '0')} ${month.replace('.', '').slice(0, 3)}`;
}

/** Subjects of recent posts, waiting drafts and rejected ones, and dishes shown lately. */
export function usedLines(options: { archive: ArchivePost[]; posts: PostRow[]; dishes: Dish[]; now: Date }): string[] {
  const { archive, posts, dishes, now } = options;
  const lines: string[] = [];
  for (const post of archive) {
    if (!post.created_time || !post.message) continue;
    const created = new Date(post.created_time);
    if (now.getTime() - created.getTime() < 90 * DAY) lines.push(`- posted ${dayMonth(created)}: ${short(post.message)}`);
  }
  const recentDishes = new Set<number>();
  for (const post of posts) {
    const created = new Date(post.created_at);
    const age = now.getTime() - created.getTime();
    if (!post.generated) {
      if (post.status === 'draft') lines.push(`- waiting: ${short(post.caption)}`);
      continue;
    }
    if (age < 180 * DAY) {
      const subject = `${post.generated.topic ?? post.name} (${post.generated.trend ?? ''})`;
      if (post.status === 'rejected') {
        const reason = post.reject_reason ? `. The owner's reason: ${post.reject_reason}` : '';
        lines.push(`- REJECTED by the owner ${dayMonth(created)}: ${subject}${reason}`);
      } else {
        lines.push(`- generated ${dayMonth(created)}: ${subject}`);
      }
    }
    if (age < 30 * DAY) for (const id of post.generated.product_ids ?? []) recentDishes.add(id);
  }
  const names = [...recentDishes].map((id) => dishes.find((dish) => dish.id === id)?.name).filter(Boolean);
  if (names.length) lines.push(`- dishes shown in the last 30 days: ${names.join(', ')}`);
  return lines.slice(0, MAX_USED);
}

/** Generated texts the owner changed before publishing them, newest first. `posts` is newest first. */
export function ownerEdits(posts: PostRow[]): string[] {
  const edits: string[] = [];
  for (const post of posts) {
    const written = post.generated?.caption;
    if (!written || !post.published_caption) continue;
    if (squash(written) === squash(post.published_caption)) continue;
    edits.push(`Written:\n${written.trim()}\n\nWhat the owner published:\n${post.published_caption.trim()}`);
    if (edits.length === MAX_OWNER_EDITS) break;
  }
  return edits;
}

// ---------------------------------------------------------------------------
// The question and the task
// ---------------------------------------------------------------------------

export type PlanOptions = {
  count: number;
  format: PostFormat;
  /** 'auto': the model chooses per post. */
  goal: Goal | 'auto';
  shape: Shape;
  /** The owner's request in their words. Empty: none. */
  request: string;
  promotions: boolean;
};

export function taskText(options: PlanOptions): string {
  const task = options.count === 1 ? 'Plan and write 1 post.' : `Plan and write ${options.count} posts that differ in dish, idea and look.`;
  const ratio = options.shape === 'square' ? '1:1' : '4:5';
  const formats: Record<PostFormat, string> = {
    ai:
      `An image model draws the image from your \`image_brief\`, guided by the menu photos of the dishes in \`product_ids\` and the old pictures you pick. ` +
      `It is ${options.shape} (${ratio}) and will be seen small on a phone, so plan one clear subject and few words.`,
    photo:
      `The image is the real menu photo of the first dish in \`product_ids\`, which must have a photo, cut to ${options.shape} (${ratio}). ` +
      'Your `image_words` go in a red band across it, so keep them short. `image_brief`, `dish_pictures` and `style_pictures` are not used: leave them empty.',
    photos:
      `The post shows 2 to ${MAX_PHOTOS} real menu photos, of the dishes in \`product_ids\` in that order, each of which must have a photo. ` +
      'Your `image_words` go in a red band on the first. `image_brief`, `dish_pictures` and `style_pictures` are not used: leave them empty.',
    link:
      "The post is a link: Facebook shows the linked page's own picture and title under the text, so `link` must be a page of our website. " +
      'There is no image: leave `image_words`, `image_brief`, `dish_pictures` and `style_pictures` empty.',
  };
  const goal =
    options.goal === 'auto'
      ? `Choose each post's \`goal\` from these, whichever the idea serves best:\n${Object.entries(GOAL_TEXT)
          .map(([name, text]) => `- ${name}: ${text}.`)
          .join('\n')}`
      : `Every post's \`goal\` is ${options.goal}: ${GOAL_TEXT[options.goal]}.`;
  const timing =
    '`suggested_time` is when the post would do best: lunch ideas go up mid-morning, dinner ideas mid-afternoon, catering on weekday mornings, weekend ideas on Thursday or Friday.';
  return [task, formats[options.format], goal, timing].join('\n\n');
}

export type QuestionInput = {
  options: PlanOptions;
  now: Date;
  trends: Trend[];
  research: string;
  dishes: Dish[];
  ordersCounted: number | null;
  stores: Store[];
  site: SiteInfo | null;
  promotions: Promotion[];
  seeds: Seed[];
  edits: string[];
  used: string[];
  store: Store | null;
};

export function planningQuestion(input: QuestionInput): string {
  const { options, now } = input;
  const time = hobartParts(now).time;
  const parts = [
    `Today is ${longDate(now)}, ${time} in Hobart. It is ${season(now)}.`,
    block('search_trends', trendsText(input.trends)),
    block('web_research', input.research),
    block('menu', menuText(input.dishes, input.ordersCounted)),
    block('stores', input.stores.map(storeLine).join('\n')),
    block('allowed_links', allowedPages(input.site).join('\n')),
  ];
  if (options.promotions) {
    parts.push(`${block('promotions', input.promotions.map(promotionLine).join('\n'))}\nThese are the only offers you may mention, word for word.`);
  }
  if (options.format === 'ai') {
    const { dishes, styles } = choices(input.seeds);
    parts.push(block('dish_pictures', dishes.map(dishPictureLine).join('\n')), block('style_pictures', styles.map(stylePictureLine).join('\n')));
  }
  parts.push(block('owner_edits', input.edits.join('\n\n')), block('already_used', input.used.join('\n')));
  if (options.request) {
    parts.push(`${block('owner_request', options.request)}\nEvery post must be about this request. Use a trend only if it suits the request.`);
  }
  if (input.store) {
    parts.push(
      `${block('one_store', storeLine(input.store))}\nEvery post is for this store only: name its suburb, and link to its page or its ordering site.`,
    );
  }
  parts.push(taskText(options));
  return parts.join('\n\n');
}
