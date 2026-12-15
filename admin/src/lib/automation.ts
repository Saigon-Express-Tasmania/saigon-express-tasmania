/**
 * The automation that runs on Supabase (supabase/migrations/20261215120000_automation.sql): its
 * weekly schedules, the posts it has waiting and its recent runs. Admins may read all of it, change
 * a schedule, start a run and stop one; only the `automation` Edge Function writes the runs.
 */
import supabase from '@/lib/supabase/client';
import {
  type AutoType,
  type BlogOptions,
  cleanTime,
  type KeywordOptions,
} from '../../../supabase/functions/_shared/automation/options.ts';
import { monthStart } from '../../../supabase/functions/_shared/automation/slots.ts';

export type AutomationTask = 'seo_keywords' | 'blog_posts';

export type AutomationSchedule = {
  task: AutomationTask;
  enabled: boolean;
  /** 0 = Sunday … 6 = Saturday, with runTime in Hobart time. */
  weekday: number;
  runTime: string;
  options: unknown;
  nextRunAt: string | null;
  lastRunAt: string | null;
};

export type AutomationRun = {
  id: number;
  kind: 'seo_keywords' | 'blog_week' | 'blog_post' | 'blog_live';
  trigger: 'schedule' | 'manual';
  status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled';
  input: { type?: AutoType; count?: number; draft?: boolean };
  step: string;
  note: string;
  error: string | null;
  publish_at: string | null;
  post_id: number | null;
  cost_usd: number;
  created_at: string;
  finished_at: string | null;
};

export type UpcomingPost = { id: number; title: string; published_at: string; type: AutoType | null };

export type AutomationData = {
  schedules: Record<AutomationTask, AutomationSchedule>;
  /** Newest first. */
  runs: AutomationRun[];
  upcoming: UpcomingPost[];
  /** What this month's runs have cost (US$), in Hobart months as the monthly limit counts them. */
  monthCostUsd: number;
};

/** The tables are not in the database yet. */
export class AutomationMissing extends Error {}

const RUN_COLUMNS =
  'id, kind, trigger, status, input, step, note, error, publish_at, post_id, cost_usd, created_at, finished_at';

export const isOpenRun = (run: AutomationRun) => run.status === 'queued' || run.status === 'running';

export async function loadAutomation(): Promise<AutomationData> {
  const now = new Date();
  const [schedules, runs, upcoming] = await Promise.all([
    supabase.from('automation_schedules').select('task, enabled, weekday, run_time, options, next_run_at, last_run_at'),
    // A month makes about 40 runs, the go-live ones included.
    supabase.from('automation_runs').select(RUN_COLUMNS).order('id', { ascending: false }).limit(200),
    supabase
      .from('blog_posts')
      .select('id, title, published_at, type:reference->generated->>type')
      .eq('is_published', true)
      .gt('published_at', now.toISOString())
      .order('published_at')
      .limit(20),
  ]);
  const error = schedules.error ?? runs.error ?? upcoming.error;
  if (error) {
    // PGRST205: not in the API's schema; 42P01: no such table.
    if (error.code === 'PGRST205' || error.code === '42P01') throw new AutomationMissing(error.message);
    throw new Error(error.message);
  }

  const byTask = new Map(
    (schedules.data ?? []).map((row) => [
      row.task as AutomationTask,
      {
        task: row.task as AutomationTask,
        enabled: !!row.enabled,
        weekday: Number(row.weekday),
        runTime: cleanTime(row.run_time, '07:00'),
        options: row.options as unknown,
        nextRunAt: row.next_run_at as string | null,
        lastRunAt: row.last_run_at as string | null,
      },
    ]),
  );
  const keywords = byTask.get('seo_keywords');
  const posts = byTask.get('blog_posts');
  if (!keywords || !posts) throw new Error('Only admins can see the automation.');

  const list = ((runs.data ?? []) as AutomationRun[]).map((run) => ({ ...run, cost_usd: Number(run.cost_usd ?? 0) }));
  const since = monthStart(now).getTime();
  return {
    schedules: { seo_keywords: keywords, blog_posts: posts },
    runs: list,
    upcoming: (upcoming.data ?? []) as unknown as UpcomingPost[],
    monthCostUsd: list
      .filter((run) => Date.parse(run.created_at) >= since)
      .reduce((sum, run) => sum + run.cost_usd, 0),
  };
}

export async function saveSchedule(
  task: AutomationTask,
  changes: { enabled?: boolean; weekday?: number; runTime?: string; options?: BlogOptions | KeywordOptions },
): Promise<void> {
  const { runTime, ...rest } = changes;
  const { data, error } = await supabase
    .from('automation_schedules')
    .update({ ...rest, ...(runTime === undefined ? {} : { run_time: runTime }) })
    .eq('task', task)
    .select('task');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('Only admins can change the automation.');
}

/** Queues a task now; the next minute's tick starts it. */
export async function runAutomationNow(
  task: AutomationTask,
  { count, draft = false }: { count?: number; draft?: boolean } = {},
): Promise<void> {
  const { error } = await supabase.rpc('automation_run_now', {
    p_task: task,
    p_count: count ?? null,
    p_draft: draft,
  });
  if (error) throw new Error(error.message);
}

export async function stopAutomationRun(id: number): Promise<void> {
  const { data, error } = await supabase.rpc('automation_cancel', { p_id: id });
  if (error) throw new Error(error.message);
  if (!data) throw new Error('This run has already finished.');
}

/** Takes a post that has not gone live yet off the calendar, as a draft. */
export async function holdBackPost(id: number): Promise<void> {
  const { data, error } = await supabase
    .from('blog_posts')
    .update({ is_published: false })
    .eq('id', id)
    .gt('published_at', new Date().toISOString())
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error('This post is already live: unpublish it on the Blog posts page.');
}
