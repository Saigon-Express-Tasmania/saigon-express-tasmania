import { useMemo, useState } from 'react';
import { AlertTriangle, CalendarClock, ExternalLink, Eye, Loader2, RotateCcw, Sparkles, Trash2, X } from 'lucide-react';
import { toast } from 'sonner';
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
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { captionWarnings, type Goal, GOALS, textWarnings } from '@/lib/ai/scopes/facebook/checks';
import type { PostRow } from '@/lib/ai/scopes/facebook/planning';
import type { PageStatus } from '@/lib/facebook/page-api';
import supabase from '@/lib/supabase/client';
import { cn } from '@/lib/utils';
import { PublishDialog } from './PublishDialog';
import { errorText, fromHobartInput, hobartText, POST_TYPE_LABELS, STATUS_LABELS, STATUS_STYLES, toHobartInput } from './shared';

const EDITABLE = ['draft', 'failed'];

/** Saves fields of a post, unless someone changed it since it was loaded. */
async function savePost(post: PostRow, changes: Record<string, unknown>): Promise<void> {
  const { data, error } = await supabase
    .from('fb_posts')
    .update(changes)
    .eq('id', post.id)
    .eq('updated_at', post.updated_at)
    .select('id');
  if (error) throw new Error(error.message);
  if (!data?.length) throw new Error(`${post.name} was changed somewhere else. Reload the list and try again.`);
}

function replaceFirstLine(caption: string, line: string): string {
  const lines = caption.split('\n');
  lines[0] = line;
  return lines.join('\n');
}

export function PostCard({ post, page, onChanged }: { post: PostRow; page: PageStatus | null; onChanged: () => void }) {
  const assistant = useAiAssistant();
  const editable = EDITABLE.includes(post.status);
  const generated = post.generated ?? {};
  const goal: Goal = (GOALS as readonly string[]).includes(generated.goal ?? '') ? (generated.goal as Goal) : 'engage';
  const [caption, setCaption] = useState(post.caption);
  const [schedule, setSchedule] = useState(toHobartInput(post.schedule_at));
  const [busy, setBusy] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const edited = caption !== post.caption;
  const savedSchedule = toHobartInput(post.schedule_at);
  const scheduleChanged = schedule !== savedSchedule;
  const liveWarnings = useMemo(
    () =>
      edited
        ? [
            ...textWarnings(caption, generated.image_words ?? [], generated.request ?? '', null),
            ...captionWarnings(caption, goal, { linkCard: post.post_type === 'link' }),
          ]
        : [],
    [caption, edited, generated.image_words, generated.request, goal, post.post_type],
  );

  const run = async (what: string, action: () => Promise<void>, done?: string) => {
    setBusy(what);
    try {
      await action();
      if (done) toast.success(done);
      onChanged();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const saveSchedule = () => {
    const moment = schedule ? fromHobartInput(schedule) : null;
    if (schedule && !moment) {
      toast.error('That is not a date and time.');
      return;
    }
    void run('schedule', () => savePost(post, { schedule_at: moment?.toISOString() ?? null }), moment ? 'Schedule saved.' : 'Schedule cleared.');
  };

  const openInAssistant = () => {
    if (post.conversation_id) {
      void assistant.loadConversation(post.conversation_id).catch((err) => toast.error(errorText(err)));
      return;
    }
    assistant.setScope('facebook');
    assistant.setOpen(true);
    toast.info(`Ask the assistant about ${post.name}.`);
  };

  return (
    <Card>
      <CardContent className="grid gap-4 p-4 md:grid-cols-[minmax(0,260px)_1fr]">
        <div className="space-y-2">
          {post.images.length > 0 ? (
            <div className={cn('grid gap-1.5', post.images.length > 1 && 'grid-cols-2')}>
              {post.images.map((image) => (
                <a key={image.url} href={image.url} target="_blank" rel="noreferrer" title="Open full size">
                  <img
                    src={image.url}
                    alt={image.made_by_ai ? 'Drawn by AI' : 'Menu photo'}
                    className="w-full rounded-md border object-cover"
                    style={{ aspectRatio: image.width && image.height ? `${image.width} / ${image.height}` : '1 / 1' }}
                    loading="lazy"
                  />
                </a>
              ))}
            </div>
          ) : (
            <div className="flex aspect-square items-center justify-center rounded-md border text-xs text-muted-foreground">
              {post.post_type === 'link' ? 'Facebook shows the page’s own picture' : 'No image'}
            </div>
          )}
          {post.images.some((image) => image.made_by_ai) && (
            <p className="text-xs text-muted-foreground">Drawn by AI and labelled as AI-made.</p>
          )}
        </div>

        <div className="min-w-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{post.name}</span>
            <span className={cn('rounded-full px-2 py-0.5 text-xs font-medium', STATUS_STYLES[post.status])}>
              {STATUS_LABELS[post.status] ?? post.status}
            </span>
            <span className="text-xs text-muted-foreground">
              {POST_TYPE_LABELS[post.post_type] ?? post.post_type} · goal {goal} · made by {post.origin} · {hobartText(post.created_at)}
            </span>
          </div>

          {generated.topic && (
            <p className="text-sm text-muted-foreground">
              <span className="font-medium text-foreground">{generated.topic}</span>
              {generated.why ? ` — ${generated.why}` : ''}
              {generated.trend ? ` (trend: ${generated.trend}${generated.trend_source ? `, ${generated.trend_source}` : ''})` : ''}
            </p>
          )}

          {editable ? (
            <div className="space-y-2">
              <Textarea value={caption} onChange={(event) => setCaption(event.target.value)} rows={8} className="text-sm" />
              {(generated.alt_openings ?? []).length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="text-muted-foreground">Other first lines:</span>
                  {(generated.alt_openings ?? []).map((line) => (
                    <button
                      key={line}
                      type="button"
                      className="rounded-full border px-2 py-0.5 text-left hover:bg-muted"
                      onClick={() => setCaption((current) => replaceFirstLine(current, line))}
                    >
                      {line}
                    </button>
                  ))}
                </div>
              )}
              {edited && (
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy !== null} onClick={() => void run('caption', () => savePost(post, { caption: caption.trim() }), 'Text saved.')}>
                    {busy === 'caption' && <Loader2 className="animate-spin" />}
                    Save text
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setCaption(post.caption)}>
                    Undo changes
                  </Button>
                </div>
              )}
            </div>
          ) : (
            <p className="whitespace-pre-wrap rounded-md border bg-muted/30 p-3 text-sm">{post.published_caption ?? post.caption}</p>
          )}

          {(edited ? liveWarnings : (generated.warnings ?? [])).map((warning) => (
            <p key={warning} className="flex gap-1 text-xs text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>{warning}</span>
            </p>
          ))}

          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            {(post.link || generated.link) && (
              <>
                <dt className="text-muted-foreground">Link</dt>
                <dd className="break-all">{post.link ?? generated.link}</dd>
              </>
            )}
            {generated.suggested_time && (
              <>
                <dt className="text-muted-foreground">Best time</dt>
                <dd>{hobartText(generated.suggested_time)}</dd>
              </>
            )}
            {post.schedule_at && (
              <>
                <dt className="text-muted-foreground">Scheduled for</dt>
                <dd>{hobartText(post.schedule_at)}</dd>
              </>
            )}
            {post.published_at && (
              <>
                <dt className="text-muted-foreground">Published</dt>
                <dd>{hobartText(post.published_at)}</dd>
              </>
            )}
            {post.reject_reason && (
              <>
                <dt className="text-muted-foreground">Rejected because</dt>
                <dd>{post.reject_reason}</dd>
              </>
            )}
            {generated.usd != null && generated.usd > 0 && (
              <>
                <dt className="text-muted-foreground">Image cost</dt>
                <dd>${generated.usd.toFixed(2)}</dd>
              </>
            )}
          </dl>

          {editable && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <Label htmlFor={`schedule-${post.id}`} className="text-xs">
                  Schedule (Hobart time; empty = publish straight away)
                </Label>
                <Input
                  id={`schedule-${post.id}`}
                  type="datetime-local"
                  className="w-56"
                  value={schedule}
                  onChange={(event) => setSchedule(event.target.value)}
                />
              </div>
              {generated.suggested_time && toHobartInput(generated.suggested_time) !== schedule && (
                <Button size="sm" variant="outline" onClick={() => setSchedule(toHobartInput(generated.suggested_time))}>
                  <CalendarClock />
                  Use the best time
                </Button>
              )}
              {scheduleChanged && (
                <Button size="sm" disabled={busy !== null} onClick={saveSchedule}>
                  {busy === 'schedule' && <Loader2 className="animate-spin" />}
                  Save schedule
                </Button>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2 border-t pt-3">
            {(editable || post.status === 'unknown') && (
              <Button
                size="sm"
                disabled={busy !== null || edited || scheduleChanged}
                title={edited || scheduleChanged ? 'Save your changes first' : undefined}
                onClick={() => setPublishing(true)}
              >
                <Eye />
                {post.schedule_at ? 'Preview and schedule' : 'Preview and publish'}
              </Button>
            )}
            {post.permalink && (
              <Button size="sm" variant="outline" asChild>
                <a href={post.permalink} target="_blank" rel="noreferrer">
                  <ExternalLink />
                  Open on Facebook
                </a>
              </Button>
            )}
            {editable && (
              <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setRejecting(true)}>
                <X />
                Reject
              </Button>
            )}
            {post.status === 'rejected' && (
              <Button
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void run('restore', () => savePost(post, { status: 'draft', reject_reason: null, rejected_at: null }), 'Back in the drafts.')}
              >
                <RotateCcw />
                Restore as draft
              </Button>
            )}
            <Button size="sm" variant="ghost" onClick={openInAssistant}>
              <Sparkles className="text-violet-600" />
              Open in assistant
            </Button>
            {(post.status === 'draft' || post.status === 'rejected') && (
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" disabled={busy !== null} onClick={() => setDeleting(true)}>
                <Trash2 />
                Delete
              </Button>
            )}
          </div>
        </div>
      </CardContent>

      <AlertDialog open={rejecting} onOpenChange={setRejecting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reject {post.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The reason is shown to the assistant and fbposter when they plan new posts, so they avoid the same thing.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <Textarea value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Why not this one?" rows={3} />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={!reason.trim()}
              onClick={() =>
                void run(
                  'reject',
                  () => savePost(post, { status: 'rejected', reject_reason: reason.trim(), rejected_at: new Date().toISOString() }),
                  'Rejected.',
                )
              }
            >
              Reject
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {post.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The draft is removed for good, and the assistant no longer learns from it. Reject it instead to keep the reason.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              onClick={() =>
                void run(
                  'delete',
                  async () => {
                    const { error } = await supabase.from('fb_posts').delete().eq('id', post.id);
                    if (error) throw new Error(error.message);
                  },
                  'Deleted.',
                )
              }
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {publishing && <PublishDialog post={post} page={page} onClose={() => setPublishing(false)} onDone={onChanged} />}
    </Card>
  );
}
