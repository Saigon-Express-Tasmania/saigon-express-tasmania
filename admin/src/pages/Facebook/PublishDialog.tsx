import { useEffect, useState } from 'react';
import { AlertTriangle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import type { PostRow } from '@/lib/ai/scopes/facebook/planning';
import { type PageStatus, previewPost, type PreviewResult, publishPost } from '@/lib/facebook/page-api';
import { errorText, hobartText, POST_TYPE_LABELS } from './shared';

/**
 * The dry run of a post (the exact requests to Meta), then Publish or Schedule. The function
 * publishes only what was shown here: it refuses if the post changed in between.
 */
export function PublishDialog({
  post,
  page,
  onClose,
  onDone,
}: {
  post: PostRow;
  page: PageStatus | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [checked, setChecked] = useState(false);
  const [sending, setSending] = useState(false);
  const [showRequests, setShowRequests] = useState(false);

  useEffect(() => {
    let cancelled = false;
    previewPost(post.id)
      .then((result) => !cancelled && setPreview(result))
      .catch((err) => !cancelled && setLoadError(errorText(err)));
    return () => {
      cancelled = true;
    };
  }, [post.id]);

  const needsCheck = post.status === 'unknown' || Boolean(preview?.duplicate);
  const connected = Boolean(preview?.page);
  const ready = preview && connected && !preview.issues.length && (!needsCheck || checked);
  const pageName = preview?.page?.name ?? page?.page?.name ?? 'the Page';
  const action = preview?.scheduled ? 'Schedule' : 'Publish';

  const send = async () => {
    if (!preview) return;
    setSending(true);
    try {
      const result = await publishPost({
        postId: post.id,
        digest: preview.digest,
        scheduleAt: preview.post.scheduleAt,
        allowDuplicate: needsCheck && checked,
      });
      if (result.outcome === 'unknown') {
        toast.error(`Facebook gave no clear answer: ${result.error} Look at the Page before trying again.`, { duration: 15_000 });
      } else if (result.outcome === 'failed') {
        toast.error(`Not posted: ${result.error}`, { duration: 15_000 });
      } else {
        toast.success(
          result.outcome === 'published'
            ? `Published on ${pageName}.`
            : `Scheduled on ${pageName} for ${hobartText(preview.post.scheduleAt)}.`,
        );
        for (const warning of result.warnings) toast.warning(warning);
      }
      onDone();
      onClose();
    } catch (err) {
      toast.error(errorText(err), { duration: 15_000 });
      onDone();
    } finally {
      setSending(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !sending && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {action} {post.name}
          </DialogTitle>
          <DialogDescription>
            A dry run first: this is exactly what would be sent to Facebook. Nothing is sent until you click {action}.
          </DialogDescription>
        </DialogHeader>

        {!preview && !loadError && (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Checking the post…
          </p>
        )}
        {loadError && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{loadError}</p>}

        {preview && (
          <div className="space-y-3 text-sm">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
              <dt className="text-muted-foreground">Page</dt>
              <dd className="font-medium">{preview.page ? preview.page.name : 'Not connected: connect it in Settings first.'}</dd>
              <dt className="text-muted-foreground">Type</dt>
              <dd>
                {POST_TYPE_LABELS[post.post_type] ?? post.post_type}
                {post.images.length > 1 ? `, ${post.images.length} photos` : ''}
              </dd>
              <dt className="text-muted-foreground">When</dt>
              <dd className="font-medium">{preview.scheduled ? hobartText(preview.post.scheduleAt) + ' (Hobart)' : 'Straight away'}</dd>
              <dt className="text-muted-foreground">Graph API</dt>
              <dd>{preview.graphVersion}</dd>
            </dl>

            {preview.issues.map((issue) => (
              <p key={issue} className="flex gap-1 text-destructive">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {issue}
              </p>
            ))}

            {preview.duplicate && (
              <p className="flex gap-1 rounded-md bg-amber-50 p-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                {preview.duplicate}
              </p>
            )}
            {post.status === 'unknown' && (
              <p className="flex gap-1 rounded-md bg-amber-50 p-2 text-amber-800 dark:bg-amber-500/10 dark:text-amber-200">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                The last try got no clear answer from Facebook, so the post may already be on the Page. Look at the Page first.
              </p>
            )}
            {needsCheck && (
              <div className="flex items-center gap-2">
                <Checkbox id="checked-page" checked={checked} onCheckedChange={(value) => setChecked(value === true)} />
                <Label htmlFor="checked-page">I checked the Page: it is not there, post it anyway</Label>
              </div>
            )}

            <div className="rounded-md border bg-muted/30 p-3">
              <p className="whitespace-pre-wrap">{post.caption}</p>
              {post.link && <p className="mt-2 break-all text-muted-foreground">{post.link}</p>}
            </div>

            <button type="button" className="text-xs text-muted-foreground underline" onClick={() => setShowRequests((shown) => !shown)}>
              {showRequests ? 'Hide' : 'Show'} the {preview.requests.length} request{preview.requests.length === 1 ? '' : 's'} to Meta
            </button>
            {showRequests && (
              <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 text-xs">
                {preview.requests.map((request) => `${request.method} ${request.url}\n${JSON.stringify(request.data, null, 2)}`).join('\n\n')}
              </pre>
            )}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <Button disabled={!ready || sending} onClick={() => void send()}>
            {sending && <Loader2 className="animate-spin" />}
            {action} on {pageName}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
