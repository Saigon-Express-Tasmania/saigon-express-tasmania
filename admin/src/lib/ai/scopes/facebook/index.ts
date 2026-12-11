/**
 * The "Facebook posts" scope: plans, writes and illustrates Facebook posts the way fbposter does,
 * and saves them as drafts. Publishing is done by a person on the Facebook posts page; this
 * scope cannot publish (it never imports lib/facebook/page-api, which a test checks).
 */
import { z } from 'zod';
import brandBrief from '../../../../../../scripts/blog-brand-brief.md?raw';
import facebookBriefFile from '../../../../../../fbposter/brand/facebook-brief.md?raw';
import supabase from '@/lib/supabase/client';
import type { AiScope, ToolContext, ToolResult } from '../../types';
import { ToolInputError } from '../menu/data';
import { hobartParts, longDate, season } from './checks';
import { hobartDay, latestTrends, loadFbConfig } from './data';
import knowledge from './knowledge.md?raw';
import { getPlanningContext, getPost, listPosts, researchWeb, viewPictures } from './read-tools';
import {
  buildFacebookTools,
  composePhotoImageInput,
  drawPostImageInput,
  facebookToolSpec,
  getPlanningContextInput,
  getPostInput,
  listPostsInput,
  rejectPostDraftInput,
  researchWebInput,
  savePostDraftInput,
  updatePostDraftInput,
  viewPicturesInput,
} from './tools';
import { composePhotoImage, drawPostImage, rejectPostDraft, savePostDraft, updatePostDraft } from './write-tools';

type Runner = (raw: unknown, context: ToolContext) => Promise<ToolResult>;

function runner<S extends z.ZodType>(schema: S, run: (input: z.output<S>, context: ToolContext) => Promise<ToolResult>): Runner {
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
  get_planning_context: runner(getPlanningContextInput, getPlanningContext),
  research_web: runner(researchWebInput, researchWeb),
  view_pictures: runner(viewPicturesInput, (input) => viewPictures(input)),
  list_posts: runner(listPostsInput, (input) => listPosts(input)),
  get_post: runner(getPostInput, (input) => getPost(input)),
  draw_post_image: runner(drawPostImageInput, drawPostImage),
  compose_photo_image: runner(composePhotoImageInput, composePhotoImage),
  save_post_draft: runner(savePostDraftInput, savePostDraft),
  update_post_draft: runner(updatePostDraftInput, updatePostDraft),
  reject_post_draft: runner(rejectPostDraftInput, rejectPostDraft),
};

/** Where things stand now, so the model knows what is fresh and what is missing. */
async function buildOverview(): Promise<string> {
  const now = new Date();
  const [drafts, seeds, trends, research] = await Promise.all([
    supabase.from('fb_posts').select('id', { count: 'exact', head: true }).eq('status', 'draft'),
    supabase.from('fb_seed_pictures').select('id', { count: 'exact', head: true }).not('description', 'is', null),
    latestTrends().catch(() => null),
    supabase.from('fb_web_research').select('day').eq('day', hobartDay(now)).maybeSingle(),
  ]);
  const age = trends ? Math.round((now.getTime() - new Date(trends.generated_at).getTime()) / 3_600_000) : null;
  return [
    '# Now',
    '',
    `Today is ${longDate(now)}, ${hobartParts(now).time} in Hobart. It is ${season(now)}.`,
    `Drafts waiting on the Facebook posts page: ${drafts.count ?? 0}.`,
    `Described seed pictures: ${seeds.count ?? 0}.`,
    `Search trends: ${age == null ? 'none yet' : `${age} hours old`} (get_planning_context collects new ones when they are more than a day old).`,
    `Web research for today: ${research.data ? 'done (free to reuse)' : 'not yet'}.`,
  ].join('\n');
}

export const facebookScope: AiScope = {
  id: 'facebook',
  label: 'Facebook posts',
  description: 'Plan, write and illustrate Facebook posts from trends, the menu and our old posts. Drafts only: a person publishes.',
  examples: [
    'What should we post this week?',
    'Make a post about our pho for the cold weekend',
    'A catering post for office Christmas parties, from real menu photos',
    'Why did our last posts get so few reactions?',
  ],
  loadingLabel: 'Reading trends, the menu and old posts…',
  tools: buildFacebookTools(),
  isWriteTool: (name) => facebookToolSpec(name)?.write ?? true,
  async buildSystem() {
    const [config, overview] = await Promise.all([loadFbConfig(), buildOverview()]);
    const text = knowledge
      .replace('{{BRAND_BRIEF}}', brandBrief.trim())
      .replace('{{FACEBOOK_BRIEF}}', (config.facebook_brief?.trim() || facebookBriefFile).trim())
      .replace(
        '{{PLAYBOOK}}',
        config.playbook?.trim() || '(not available: there is no style guide from old posts yet. Rewrite the playbook on the Facebook posts page.)',
      );
    return [
      { type: 'text', text, cache_control: { type: 'ephemeral' } },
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
    return facebookToolSpec(name)?.label ?? name;
  },
};
