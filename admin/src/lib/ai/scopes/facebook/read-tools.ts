/**
 * Read tools of the Facebook scope, and the day's web research (paid, kept per Hobart day).
 */
import type { z } from 'zod';
import { runTaskToEnd } from '../../api';
import { canLoadImage } from '../../product-images';
import type { AiAssistantMessage, ToolContext, ToolResult } from '../../types';
import { ToolInputError } from '../menu/data';
import { longDate, short } from './checks';
import {
  configModel,
  configShape,
  findPost,
  freshTrends,
  hobartDay,
  loadArchive,
  loadFbConfig,
  loadPosts,
  loadResearch,
  loadSeedRows,
  loadShop,
  type Research,
  saveResearch,
} from './data';
import {
  findStore,
  ownerEdits,
  planningQuestion,
  promotionLive,
  seedsWithReactions,
  storeLine,
  trimTrends,
  usedLines,
} from './planning';
import { eventPages, fetchDomains, HOBART_LOCATION, MAX_SEARCHES, SEARCH_SYSTEM, searchTask } from './prompts';
import { allowPromotions } from './state';
import type { getPlanningContextInput, getPostInput, listPostsInput, researchWebInput, viewPicturesInput } from './tools';

type ImageBlock = { type: 'image'; source: { type: 'url'; url: string } };
type TextBlock = { type: 'text'; text: string };

// ---------------------------------------------------------------------------
// get_planning_context
// ---------------------------------------------------------------------------

export async function getPlanningContext(
  input: z.output<typeof getPlanningContextInput>,
  context: ToolContext,
): Promise<ToolResult> {
  const now = new Date();
  const [config, shop, trends, research, seedRows, archive, posts] = await Promise.all([
    loadFbConfig(),
    loadShop(),
    freshTrends(context.signal),
    loadResearch(hobartDay(now)),
    loadSeedRows(),
    loadArchive(),
    loadPosts(),
  ]);

  let store = null;
  if (input.store.trim()) {
    const found = findStore(shop.stores, input.store);
    if (found.length !== 1) {
      const list = shop.stores.map(storeLine).join('\n');
      throw new ToolInputError(
        found.length ? `"${input.store}" could mean several stores:\n${list}` : `No store matches "${input.store}". The stores:\n${list}`,
      );
    }
    store = found[0];
  }
  if (input.promotions) allowPromotions(context.conversationId);

  const question = planningQuestion({
    options: {
      count: input.count,
      format: input.format,
      goal: input.goal,
      shape: input.shape ?? configShape(config),
      request: input.request.trim(),
      promotions: input.promotions,
    },
    now,
    trends: trimTrends(trends.snapshot?.items ?? []),
    research: research?.notes ?? '',
    dishes: shop.dishes,
    ordersCounted: shop.ordersCounted,
    stores: shop.stores,
    site: shop.site,
    promotions: shop.promotions.filter((promotion) => promotionLive(promotion, now)),
    seeds: seedsWithReactions(seedRows, archive),
    edits: ownerEdits(posts),
    used: usedLines({ archive, posts, dishes: shop.dishes, now }),
    store,
  });

  const notes = [...shop.problems, ...trends.warnings];
  if (!research) {
    notes.push("There is no web research for today yet. research_web finds today's forecast, trends and events (paid, about $0.10 to $0.40).");
  }
  if (!config.playbook?.trim()) notes.push('There is no playbook from old posts yet: rewrite it on the Facebook posts page (Update seeds).');
  if (trends.snapshot) {
    notes.push(`Search trends from ${new Date(trends.snapshot.generated_at).toLocaleString('en-AU', { timeZone: 'Australia/Hobart' })} (${trends.snapshot.origin}).`);
  }
  const text = notes.length ? `${question}\n\n<notes_for_you>\n${notes.map((note) => `- ${note}`).join('\n')}\n</notes_for_you>` : question;
  return { content: text, summary: `Read ${shop.dishes.length} dishes, ${trends.snapshot?.items.length ?? 0} trends${research ? ', today\'s research' : ''}` };
}

// ---------------------------------------------------------------------------
// research_web
// ---------------------------------------------------------------------------

type Source = { url: string; title: string };

function sourcesOf(message: AiAssistantMessage): Source[] {
  const found: Source[] = [];
  for (const block of message.content as unknown as Array<Record<string, unknown>>) {
    if (block.type === 'web_search_tool_result' && Array.isArray(block.content)) {
      for (const item of block.content as Array<Record<string, unknown>>) {
        if (typeof item.url === 'string') found.push({ url: item.url, title: String(item.title ?? '') });
      }
    } else if (block.type === 'web_fetch_tool_result') {
      const content = (block.content ?? {}) as Record<string, unknown>;
      if (content.type === 'web_fetch_result' && typeof content.url === 'string') {
        const document = (content.content ?? {}) as Record<string, unknown>;
        found.push({ url: content.url, title: String(document.title ?? '') });
      }
    }
  }
  return found;
}

/** The notes: the text after the last search or page read, which is the written-up answer. */
export function researchNotes(message: AiAssistantMessage): string {
  const blocks = message.content as unknown as Array<{ type: string; text?: string }>;
  let lastTool = -1;
  blocks.forEach((block, index) => {
    if (block.type.endsWith('_tool_result')) lastTool = index;
  });
  const after = blocks.slice(lastTool + 1).filter((block) => block.type === 'text');
  const chosen = after.length ? after : blocks.filter((block) => block.type === 'text');
  return chosen
    .map((block) => block.text ?? '')
    .join('')
    .trim();
}

/** Today's web research: saved per Hobart day, so it is paid for once a day unless refreshed. */
export async function runResearch(options: {
  refresh?: boolean;
  conversationId?: string | null;
  scope?: string | null;
  signal?: AbortSignal;
}): Promise<{ research: Research; costUsd: number; reused: boolean }> {
  const now = new Date();
  const day = hobartDay(now);
  const saved = await loadResearch(day);
  if (saved && !options.refresh) return { research: saved, costUsd: 0, reused: true };
  const config = await loadFbConfig();
  const model = configModel(config, 'research_model');
  const pages = eventPages(config.event_pages ?? '');
  const { messages, costUsd } = await runTaskToEnd(
    {
      purpose: 'research',
      conversationId: options.conversationId ?? null,
      scope: options.scope ?? 'facebook',
      model,
      effort: 'medium',
      maxTokens: 16_000,
      system: SEARCH_SYSTEM,
      messages: [{ role: 'user', content: searchTask(longDate(now), pages) }],
      webTools: {
        searches: MAX_SEARCHES,
        fetchDomains: fetchDomains(pages),
        maxFetches: pages.length + 1,
        location: { city: HOBART_LOCATION.city, region: HOBART_LOCATION.region, country: HOBART_LOCATION.country, timezone: HOBART_LOCATION.timezone },
      },
    },
    options.signal,
  );
  const last = messages[messages.length - 1];
  if (last.stop_reason === 'refusal') throw new Error('Claude declined the web research.');
  if (last.stop_reason === 'max_tokens') throw new Error('The research was cut off because it was too long. Try again.');
  const notes = researchNotes(last);
  if (!notes) throw new Error('The web research came back empty. Try again later.');
  const sources = [...new Map(messages.flatMap(sourcesOf).map((source) => [source.url, source])).values()];
  const research = { day, notes, sources, model, cost_usd: Math.round(costUsd * 10_000) / 10_000 };
  await saveResearch(research);
  return { research: { ...research, created_at: new Date().toISOString() }, costUsd, reused: false };
}

export async function researchWeb(input: z.output<typeof researchWebInput>, context: ToolContext): Promise<ToolResult> {
  const { research, costUsd, reused } = await runResearch({
    refresh: input.refresh,
    conversationId: context.conversationId,
    scope: context.scope,
    signal: context.signal,
  });
  if (reused) {
    return { content: `Today's research (${research.day}, already paid for):\n\n${research.notes}`, summary: "Used today's research" };
  }
  context.reportCost(costUsd);
  return {
    content: `Today's research (${research.day}, cost $${costUsd.toFixed(3)}, ${research.sources.length} pages):\n\n${research.notes}`,
    summary: `Researched the web ($${costUsd.toFixed(2)})`,
  };
}

// ---------------------------------------------------------------------------
// view_pictures
// ---------------------------------------------------------------------------

export async function viewPictures(input: z.output<typeof viewPicturesInput>): Promise<ToolResult> {
  if (!input.seed_ids.length && !input.product_ids.length) throw new ToolInputError('Name at least one seed or product id.');
  const content: Array<TextBlock | ImageBlock> = [];
  let shown = 0;
  const show = async (label: string, url: string | null | undefined) => {
    if (url && url.startsWith('https://') && (await canLoadImage(url))) {
      content.push({ type: 'text', text: `${label}:` }, { type: 'image', source: { type: 'url', url } });
      shown++;
    } else {
      content.push({ type: 'text', text: `${label}: ${url ? 'the picture could not be loaded' : 'no picture'}.` });
    }
  };
  if (input.seed_ids.length) {
    const seeds = new Map((await loadSeedRows()).map((seed) => [seed.id, seed]));
    for (const id of input.seed_ids) {
      const seed = seeds.get(id);
      if (seed?.description?.has_people) content.push({ type: 'text', text: `${id}: shows people, so it is not used.` });
      else await show(`Seed ${id}${seed?.description ? ` (${seed.description.shows})` : ''}`, seed?.image_url);
    }
  }
  if (input.product_ids.length) {
    const dishes = new Map((await loadShop()).dishes.map((dish) => [dish.id, dish]));
    for (const id of input.product_ids) {
      const dish = dishes.get(id);
      await show(`#${id} ${dish?.name ?? '(not on the website)'}`, dish?.photo);
    }
  }
  return { content, summary: `Looked at ${shown} picture${shown === 1 ? '' : 's'}` };
}

// ---------------------------------------------------------------------------
// list_posts / get_post
// ---------------------------------------------------------------------------

export async function listPosts(input: z.output<typeof listPostsInput>): Promise<ToolResult> {
  const [posts, archive] = await Promise.all([loadPosts({ status: input.status, limit: input.limit }), loadArchive()]);
  const reactions = new Map(archive.map((post) => [post.id, post]));
  const lines = ['id | name | status | type | created (Hobart) | topic | first line | reactions, comments, shares'];
  for (const post of posts) {
    const engagement = post.fb_post_id ? reactions.get(post.fb_post_id) : undefined;
    lines.push(
      [
        post.id,
        post.name,
        post.status + (post.status === 'rejected' && post.reject_reason ? ` (${short(post.reject_reason, 80)})` : ''),
        post.post_type,
        new Date(post.created_at).toLocaleString('en-AU', { timeZone: 'Australia/Hobart', dateStyle: 'medium', timeStyle: 'short' }),
        post.generated?.topic ?? '-',
        short(post.caption.split('\n')[0] ?? '', 90),
        engagement ? `${engagement.reactions}, ${engagement.comments}, ${engagement.shares}` : '-',
      ].join(' | '),
    );
  }
  return { content: lines.join('\n'), summary: `Found ${posts.length} posts` };
}

export async function getPost(input: z.output<typeof getPostInput>): Promise<ToolResult> {
  const post = await findPost(input.post);
  if (!post) throw new ToolInputError(`There is no post ${input.post}.`);
  const view = {
    ...post,
    images: post.images.map((image) => ({ url: image.url, made_by_ai: image.made_by_ai, width: image.width, height: image.height })),
  };
  const text = JSON.stringify(view);
  if (!input.include_images || !post.images.length) return { content: text, summary: `Read ${post.name}` };
  const content: Array<TextBlock | ImageBlock> = [{ type: 'text', text }];
  for (const image of post.images) {
    if (await canLoadImage(image.url)) content.push({ type: 'image', source: { type: 'url', url: image.url } });
  }
  return { content, summary: `Read ${post.name}` };
}
