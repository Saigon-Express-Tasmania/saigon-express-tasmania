import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
import { CalendarClock, KeyRound, Loader2, Newspaper, Play, RefreshCcw, Square } from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { formatUsd } from '@/components/ai-assistant/format';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  AutomationMissing,
  holdBackPost,
  isOpenRun,
  loadAutomation,
  runAutomationNow,
  saveSchedule,
  stopAutomationRun,
  type AutomationData,
  type AutomationRun,
  type AutomationSchedule,
  type AutomationTask,
} from '@/lib/automation';
import {
  AUTO_TYPES,
  parseBlogOptions,
  parseKeywordOptions,
  type AutoType,
} from '../../../../supabase/functions/_shared/automation/options.ts';
import { SettingsSection, StatusChip, type SectionStatus } from './SettingsSection';
import { useSettingsSections } from './settingsSections';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

const TYPE_LABEL: Record<AutoType, string> = { seo: 'Keyword article', recipe: 'Recipe', news: 'News' };

/** What a run is doing at each step. */
const STEP_LABEL: Record<string, string> = {
  '': 'Starting',
  trends: 'Collecting trends',
  pick: 'Choosing keywords',
  volumes: 'Getting search volumes',
  research: 'Reading the web',
  plan: 'Planning',
  photos: 'Finding photos',
  write: 'Writing',
  revise: 'Revising',
  save: 'Saving',
};

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Mon 21 Dec, 9:00 am", in Hobart time like every time in this section. */
function hobartTime(value: string): string {
  return new Date(value).toLocaleString('en-AU', {
    timeZone: 'Australia/Hobart',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** "07:00" as "7:00 am". */
function clock(time: string): string {
  const [hours, minutes] = time.split(':').map(Number);
  return `${hours % 12 || 12}:${String(minutes).padStart(2, '0')} ${hours < 12 ? 'am' : 'pm'}`;
}

function runTitle(run: AutomationRun): string {
  if (run.kind === 'seo_keywords') return 'New keywords';
  if (run.kind === 'blog_week') return run.input.count ? `Queue ${plural(run.input.count, 'post')}` : 'Queue the week’s posts';
  if (run.kind === 'blog_live') return 'Post goes live';
  return run.input.type ? TYPE_LABEL[run.input.type] : 'Blog post';
}

function runStatus(run: AutomationRun): { text: string; kind: 'ok' | 'info' | 'error' | 'off' } {
  if (run.status === 'done') return { text: 'Done', kind: 'ok' };
  if (run.status === 'failed') return { text: 'Failed', kind: 'error' };
  if (run.status === 'cancelled') return { text: 'Stopped', kind: 'off' };
  if (run.status === 'queued') return { text: 'Waiting', kind: 'info' };
  return { text: STEP_LABEL[run.step] ?? 'Running', kind: 'info' };
}

// ---------------------------------------------------------------------------
// One task: its switch, its time and its options
// ---------------------------------------------------------------------------

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-xs font-medium">
        {label}
      </Label>
      {children}
    </div>
  );
}

/** The schedule and options as edited: numbers stay text until saved. */
type Draft = {
  weekday: number;
  runTime: string;
  count: string;
  everyDays: string;
  publishTime: string;
  types: AutoType[];
  publish: boolean;
  monthlyBudgetUsd: string;
};

function toDraft(schedule: AutomationSchedule): Draft {
  const blog = parseBlogOptions(schedule.options);
  return {
    weekday: schedule.weekday,
    runTime: schedule.runTime,
    count: String(parseKeywordOptions(schedule.options).count),
    everyDays: String(blog.everyDays),
    publishTime: blog.publishTime,
    types: blog.types,
    publish: blog.publish,
    monthlyBudgetUsd: String(blog.monthlyBudgetUsd),
  };
}

function TaskPanel({
  schedule,
  lastRun,
  icon,
  title,
  running,
  onUnsaved,
  onReload,
  onRunNow,
}: {
  schedule: AutomationSchedule;
  lastRun: AutomationRun | undefined;
  icon: ReactNode;
  title: string;
  /** This task already has a run waiting or under way. */
  running: boolean;
  onUnsaved: (unsaved: boolean) => void;
  onReload: () => Promise<void>;
  onRunNow: () => void;
}) {
  const id = useId();
  const saved = toDraft(schedule);
  const [edits, setEdits] = useState<Partial<Draft>>({});
  const [busy, setBusy] = useState<'switch' | 'save' | null>(null);
  const draft = { ...saved, ...edits };
  const unsaved = JSON.stringify(draft) !== JSON.stringify(saved);
  const isBlog = schedule.task === 'blog_posts';
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setEdits((prev) => ({ ...prev, [key]: value }));

  useEffect(() => onUnsaved(unsaved), [unsaved, onUnsaved]);

  const save = async (what: 'switch' | 'save', changes: Parameters<typeof saveSchedule>[1], done: string) => {
    setBusy(what);
    try {
      await saveSchedule(schedule.task, changes);
      await onReload();
      if (what === 'save') setEdits({});
      toast.success(done);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const missing = !draft.runTime || (isBlog && !draft.publishTime)
    ? 'Choose a time.'
    : isBlog && !draft.types.length
      ? 'Choose at least one kind of post.'
      : null;
  const everyDays = parseBlogOptions(draft).everyDays;

  return (
    <div className="flex flex-col rounded-lg border">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-red-100 text-brand-red dark:bg-red-950 dark:text-red-300">
          {icon}
        </span>
        <div className="min-w-0 flex-1">
          <Label htmlFor={`${id}-on`} className="text-sm font-semibold">
            {title}
          </Label>
          <p className="text-xs text-muted-foreground">
            {schedule.enabled && schedule.nextRunAt ? `Next run ${hobartTime(schedule.nextRunAt)}` : 'Switched off'}
          </p>
        </div>
        {busy === 'switch' && <Loader2 className="size-4 animate-spin text-muted-foreground" />}
        <Switch
          id={`${id}-on`}
          checked={schedule.enabled}
          disabled={busy !== null}
          className="data-[state=checked]:bg-brand-red"
          onCheckedChange={(enabled) =>
            void save('switch', { enabled }, `${title} switched ${enabled ? 'on' : 'off'}.`)
          }
        />
      </div>

      <div className="flex-1 space-y-4 p-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label={isBlog ? 'Writing day' : 'Day'}>
            <Select value={String(draft.weekday)} onValueChange={(value) => set('weekday', Number(value))}>
              <SelectTrigger className="w-full" aria-label={isBlog ? 'Writing day' : 'Day'}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {/* Monday first. */}
                {[1, 2, 3, 4, 5, 6, 0].map((day) => (
                  <SelectItem key={day} value={String(day)}>
                    {WEEKDAYS[day]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label={isBlog ? 'Writing time' : 'Time'} htmlFor={`${id}-time`}>
            <Input id={`${id}-time`} type="time" value={draft.runTime} onChange={(e) => set('runTime', e.target.value)} />
          </Field>
          {isBlog ? (
            <>
              <Field label="Days between posts" htmlFor={`${id}-every`}>
                <Input
                  id={`${id}-every`}
                  type="number"
                  min={1}
                  max={14}
                  value={draft.everyDays}
                  onChange={(e) => set('everyDays', e.target.value)}
                />
              </Field>
              <Field label="Posts go live at" htmlFor={`${id}-publish-time`}>
                <Input
                  id={`${id}-publish-time`}
                  type="time"
                  value={draft.publishTime}
                  onChange={(e) => set('publishTime', e.target.value)}
                />
              </Field>
              <Field label="When a post is ready">
                <Select value={draft.publish ? 'publish' : 'draft'} onValueChange={(value) => set('publish', value === 'publish')}>
                  <SelectTrigger className="w-full" aria-label="When a post is ready">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="publish">Publish on its day</SelectItem>
                    <SelectItem value="draft">Save as a draft</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              <Field label="Monthly limit (US$)" htmlFor={`${id}-budget`}>
                <Input
                  id={`${id}-budget`}
                  type="number"
                  min={0}
                  max={500}
                  step={5}
                  value={draft.monthlyBudgetUsd}
                  onChange={(e) => set('monthlyBudgetUsd', e.target.value)}
                />
              </Field>
            </>
          ) : (
            <Field label="New keywords, at most" htmlFor={`${id}-count`}>
              <Input
                id={`${id}-count`}
                type="number"
                min={1}
                max={30}
                value={draft.count}
                onChange={(e) => set('count', e.target.value)}
              />
            </Field>
          )}
        </div>

        {isBlog && (
          <fieldset className="space-y-2">
            <legend className="text-xs font-medium">Kinds of post, in turn</legend>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {AUTO_TYPES.map((type) => (
                <label key={type} className="flex items-center gap-2 text-sm">
                  <Checkbox
                    checked={draft.types.includes(type)}
                    onCheckedChange={(on) =>
                      set(
                        'types',
                        AUTO_TYPES.filter((t) => (t === type ? on === true : draft.types.includes(t))),
                      )
                    }
                  />
                  {TYPE_LABEL[type]}
                </label>
              ))}
            </div>
          </fieldset>
        )}

        <p className="text-xs text-muted-foreground">
          {missing ? (
            <span className="text-destructive">{missing}</span>
          ) : isBlog ? (
            `Every ${WEEKDAYS[draft.weekday]} at ${clock(draft.runTime)} it writes the week’s posts. ${
              draft.publish
                ? `One goes live every ${everyDays === 1 ? 'day' : `${everyDays} days`} at ${clock(draft.publishTime)}, so you can read and change it before then.`
                : 'You publish them yourself on the Blog posts page.'
            } The limit covers both tasks; 0 means no limit.`
          ) : (
            `Every ${WEEKDAYS[draft.weekday]} at ${clock(draft.runTime)} it collects what people search for and adds the phrases worth a post to the SEO keywords list. Keep it before the writing time, so new posts can use them.`
          )}
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-2 border-t px-4 py-3">
        <p className="mr-auto min-w-0 text-xs text-muted-foreground">
          {lastRun ? `Last: ${hobartTime(lastRun.created_at)}, ${runStatus(lastRun).text.toLowerCase()}` : 'Has not run yet'}
        </p>
        {unsaved && (
          <Button variant="ghost" size="sm" disabled={busy !== null} onClick={() => setEdits({})}>
            Undo
          </Button>
        )}
        <Button variant="outline" size="sm" disabled={busy !== null || running || unsaved} onClick={onRunNow}>
          <Play />
          {running ? 'Running' : 'Run now'}
        </Button>
        <Button
          size="sm"
          disabled={busy !== null || !unsaved || !!missing}
          onClick={() =>
            void save(
              'save',
              {
                weekday: draft.weekday,
                runTime: draft.runTime,
                options: isBlog ? parseBlogOptions(draft) : parseKeywordOptions(draft),
              },
              'Schedule saved.',
            )
          }
        >
          {busy === 'save' && <Loader2 className="animate-spin" />}
          Save
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Run now
// ---------------------------------------------------------------------------

function RunNowDialog({
  task,
  onClose,
  onStart,
}: {
  task: AutomationTask;
  onClose: () => void;
  onStart: (options: { count?: number; draft?: boolean }) => void;
}) {
  const id = useId();
  const [count, setCount] = useState('1');
  const [draft, setDraft] = useState(false);
  const isBlog = task === 'blog_posts';
  return (
    <AlertDialog open onOpenChange={(open) => !open && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{isBlog ? 'Write blog posts now?' : 'Pull new keywords now?'}</AlertDialogTitle>
          <AlertDialogDescription>
            {isBlog
              ? 'Each post costs about US$0.20 to US$0.70 and takes about 10 minutes. It takes the next free publishing day, at least 12 hours from now.'
              : 'Collects trends and adds new keywords to the SEO keywords list. It costs about US$0.05 and takes a few minutes.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {isBlog && (
          <div className="space-y-4 text-sm">
            <Field label="How many">
              <Select value={count} onValueChange={setCount}>
                <SelectTrigger className="w-full" aria-label="How many">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="1">1 post</SelectItem>
                  <SelectItem value="2">2 posts</SelectItem>
                  <SelectItem value="3">3 posts</SelectItem>
                  <SelectItem value="week">Fill the days until the next batch</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <div className="flex items-center gap-2">
              <Checkbox id={`${id}-draft`} checked={draft} onCheckedChange={(on) => setDraft(on === true)} />
              <Label htmlFor={`${id}-draft`}>Save as drafts, do not publish</Label>
            </div>
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => onStart(isBlog ? { count: count === 'week' ? undefined : Number(count), draft } : {})}>
            Run now
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

// ---------------------------------------------------------------------------
// The section
// ---------------------------------------------------------------------------

const VISIBLE_RUNS = 12;
const REFRESH_MS = 15_000;

/**
 * The weekly keyword pull and blog batch that run on Supabase: when they run, what they may do, the
 * posts waiting to go live and what the last runs did.
 */
export function AutomationCard() {
  const [data, setData] = useState<AutomationData | null>(null);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [asking, setAsking] = useState<AutomationTask | null>(null);
  const [unsavedTasks, setUnsavedTasks] = useState<Record<string, boolean>>({});
  const open = useSettingsSections().isOpen('automation');

  const reload = useCallback(async () => {
    try {
      setData(await loadAutomation());
      setLoadError(null);
    } catch (err) {
      setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const active = data?.runs.filter((run) => isOpenRun(run) && run.kind !== 'blog_live') ?? [];
  const working = active.length > 0;

  // Follow the work while someone is looking.
  useEffect(() => {
    if (!working || !open) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) void reload();
    }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [working, open, reload]);

  const act = async (id: string, action: () => Promise<void>, done: string) => {
    setBusyId(id);
    try {
      await action();
      toast.success(done);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      await reload();
      setBusyId(null);
    }
  };

  const setKeywordsUnsaved = useCallback((on: boolean) => setUnsavedTasks((prev) => ({ ...prev, seo_keywords: on })), []);
  const setBlogUnsaved = useCallback((on: boolean) => setUnsavedTasks((prev) => ({ ...prev, blog_posts: on })), []);

  const on = data ? Object.values(data.schedules).filter((schedule) => schedule.enabled).length : 0;
  const lastFinished = data?.runs.find((run) => !isOpenRun(run));
  const status: SectionStatus[] = loading
    ? []
    : loadError && !data
      ? [loadError instanceof AutomationMissing ? { text: 'Not set up', kind: 'warn' } : { text: 'Could not load', kind: 'error' }]
      : [
          on === 2 ? { text: 'On', kind: 'ok' } : on === 1 ? { text: 'Partly on', kind: 'warn' } : { text: 'Off', kind: 'off' },
          working && { text: 'Working now', kind: 'info' },
          lastFinished?.status === 'failed' && { text: 'Last run failed', kind: 'error' },
          Object.values(unsavedTasks).some(Boolean) && { text: 'Unsaved changes', kind: 'warn' },
        ];

  const runs = data?.runs.filter((run) => run.kind !== 'blog_live' || run.status === 'failed').slice(0, VISIBLE_RUNS) ?? [];
  const limit = data ? parseBlogOptions(data.schedules.blog_posts.options).monthlyBudgetUsd : 0;
  const next = data?.upcoming[0];

  return (
    <SettingsSection
      id="automation"
      title="Automation"
      summary={
        next
          ? `New keywords and blog posts every week. Next post: ${hobartTime(next.published_at)}.`
          : 'New keywords and blog posts every week, written on Supabase.'
      }
      icon={CalendarClock}
      tone="red"
      status={status}
    >
      {loading ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : !data ? (
        <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
          {loadError instanceof AutomationMissing
            ? 'The automation is not in the database yet. Push the migration 20261215120000_automation.sql and deploy the automation function.'
            : `Could not load the automation: ${errorText(loadError)}`}
        </p>
      ) : (
        <div className="space-y-6">
          {!!loadError && (
            <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
              Could not refresh: {errorText(loadError)}
            </p>
          )}
          <div className="grid gap-4 xl:grid-cols-2">
            <TaskPanel
              schedule={data.schedules.seo_keywords}
              lastRun={data.runs.find((run) => run.kind === 'seo_keywords')}
              icon={<KeyRound className="size-4" />}
              title="New SEO keywords"
              running={active.some((run) => run.kind === 'seo_keywords')}
              onUnsaved={setKeywordsUnsaved}
              onReload={reload}
              onRunNow={() => setAsking('seo_keywords')}
            />
            <TaskPanel
              schedule={data.schedules.blog_posts}
              lastRun={data.runs.find((run) => run.kind === 'blog_week')}
              icon={<Newspaper className="size-4" />}
              title="Blog posts"
              running={active.some((run) => run.kind === 'blog_week')}
              onUnsaved={setBlogUnsaved}
              onReload={reload}
              onRunNow={() => setAsking('blog_posts')}
            />
          </div>
          <p className="text-xs text-muted-foreground">
            All times are Hobart time. This month’s runs have cost {formatUsd(data.monthCostUsd)}
            {limit > 0 ? ` of the US$${limit} limit` : ''}. Every call is in the{' '}
            <Link to="/ai-log" className="underline underline-offset-2">
              AI log
            </Link>
            .
          </p>

          <div className="space-y-2">
            <h4 className="text-sm font-semibold">Going live next</h4>
            {data.upcoming.length === 0 ? (
              <p className="text-sm text-muted-foreground">No post is waiting to go live.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {data.upcoming.map((post) => (
                  <li key={post.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                    <span className="w-40 shrink-0 text-muted-foreground tabular-nums">{hobartTime(post.published_at)}</span>
                    <Link
                      to={`/blog-posts?post=${post.id}`}
                      className="min-w-48 flex-1 font-medium underline-offset-2 hover:underline"
                    >
                      {post.title}
                    </Link>
                    {post.type && TYPE_LABEL[post.type] && <StatusChip text={TYPE_LABEL[post.type]} kind="off" />}
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={busyId !== null}
                      title="Make it a draft, so it does not go live"
                      onClick={() =>
                        void act(`post-${post.id}`, () => holdBackPost(post.id), 'Moved to drafts. It will not go live.')
                      }
                    >
                      {busyId === `post-${post.id}` && <Loader2 className="animate-spin" />}
                      Hold back
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h4 className="text-sm font-semibold">Recent runs</h4>
              <Button variant="ghost" size="sm" disabled={busyId !== null} onClick={() => void reload()}>
                <RefreshCcw />
                Refresh
              </Button>
            </div>
            {runs.length === 0 ? (
              <p className="text-sm text-muted-foreground">Nothing has run yet.</p>
            ) : (
              <ul className="divide-y rounded-lg border">
                {runs.map((run) => {
                  const chip = runStatus(run);
                  return (
                    <li key={run.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm">
                      <span className="w-40 shrink-0 text-muted-foreground tabular-nums">{hobartTime(run.created_at)}</span>
                      <StatusChip {...chip} />
                      <span className="min-w-48 flex-1">
                        <span className="font-medium">{runTitle(run)}</span>
                        {run.note && (
                          <span className="text-muted-foreground">
                            {': '}
                            {run.post_id ? (
                              <Link to={`/blog-posts?post=${run.post_id}`} className="underline-offset-2 hover:underline">
                                {run.note}
                              </Link>
                            ) : (
                              run.note
                            )}
                          </span>
                        )}
                        {run.error && <span className="block text-xs text-destructive">{run.error}</span>}
                      </span>
                      {run.cost_usd > 0 && (
                        <span className="text-xs text-muted-foreground tabular-nums">{formatUsd(run.cost_usd)}</span>
                      )}
                      {isOpenRun(run) && run.kind !== 'blog_live' && (
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busyId !== null}
                          onClick={() => void act(`run-${run.id}`, () => stopAutomationRun(run.id), 'Run stopped.')}
                        >
                          {busyId === `run-${run.id}` ? <Loader2 className="animate-spin" /> : <Square />}
                          Stop
                        </Button>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      )}

      {asking && (
        <RunNowDialog
          task={asking}
          onClose={() => setAsking(null)}
          onStart={(options) => {
            setAsking(null);
            void act('run-now', () => runAutomationNow(asking, options), 'Queued. It starts within a minute.');
          }}
        />
      )}
    </SettingsSection>
  );
}
