import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, Trash2 } from 'lucide-react';
import { Link } from 'react-router-dom';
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
import { RefreshTableButton } from '@/components/ui/refresh-table-button';
import { deletePagePost, listPagePosts, type PagePost, type PageStatus } from '@/lib/facebook/page-api';
import { errorText, hobartText } from './shared';

function PostRows({ posts, scheduled, onDelete }: { posts: PagePost[]; scheduled: boolean; onDelete: (post: PagePost) => void }) {
  if (!posts.length) return <p className="text-sm text-muted-foreground">{scheduled ? 'Nothing is scheduled.' : 'No posts.'}</p>;
  return (
    <div className="overflow-x-auto rounded-md border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
          <tr>
            <th className="px-3 py-2 font-medium">{scheduled ? 'Goes out' : 'Posted'} (Hobart)</th>
            <th className="px-3 py-2 font-medium">Text</th>
            {!scheduled && <th className="px-3 py-2 text-right font-medium">Reactions</th>}
            {!scheduled && <th className="px-3 py-2 text-right font-medium">Comments</th>}
            {!scheduled && <th className="px-3 py-2 text-right font-medium">Shares</th>}
            <th className="px-3 py-2" />
          </tr>
        </thead>
        <tbody className="divide-y">
          {posts.map((post) => (
            <tr key={post.id}>
              <td className="whitespace-nowrap px-3 py-2 align-top">{hobartText(scheduled ? post.scheduledTime : post.createdTime)}</td>
              <td className="max-w-xl px-3 py-2 align-top">
                <p className="line-clamp-3 whitespace-pre-wrap">{post.message || '(no text)'}</p>
              </td>
              {!scheduled && <td className="px-3 py-2 text-right align-top tabular-nums">{post.reactions ?? '—'}</td>}
              {!scheduled && <td className="px-3 py-2 text-right align-top tabular-nums">{post.comments ?? '—'}</td>}
              {!scheduled && <td className="px-3 py-2 text-right align-top tabular-nums">{post.shares ?? '—'}</td>}
              <td className="whitespace-nowrap px-3 py-2 text-right align-top">
                {post.permalink && (
                  <Button size="icon" variant="ghost" asChild title="Open on Facebook">
                    <a href={post.permalink} target="_blank" rel="noreferrer">
                      <ExternalLink />
                    </a>
                  </Button>
                )}
                <Button size="icon" variant="ghost" className="text-destructive" title="Delete from Facebook" onClick={() => onDelete(post)}>
                  <Trash2 />
                </Button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PagePostsTab({ page }: { page: PageStatus | null }) {
  const [published, setPublished] = useState<PagePost[]>([]);
  const [scheduled, setScheduled] = useState<PagePost[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<PagePost | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await listPagePosts(25);
      setPublished(result.published);
      setScheduled(result.scheduled);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (page?.connected) void load();
  }, [load, page?.connected]);

  if (!page?.connected) {
    return (
      <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">
        The Facebook Page is not connected. Connect it in <Link to="/settings" className="underline">Settings</Link>.
      </p>
    );
  }

  const remove = async (post: PagePost) => {
    setBusy(true);
    try {
      const result = await deletePagePost(post.id);
      toast.success('Deleted from Facebook.');
      for (const warning of result.warnings) toast.warning(warning);
      await load();
    } catch (err) {
      toast.error(errorText(err), { duration: 15_000 });
    } finally {
      setBusy(false);
      setDeleting(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <p className="text-sm text-muted-foreground">
          Posts on <span className="font-medium text-foreground">{page.page?.name}</span>, straight from Facebook.
        </p>
        <RefreshTableButton onClick={() => void load()} disabled={loading} />
        {loading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
      </div>
      {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      <section className="space-y-2">
        <h3 className="font-medium">Scheduled</h3>
        <PostRows posts={scheduled} scheduled onDelete={setDeleting} />
      </section>
      <section className="space-y-2">
        <h3 className="font-medium">Published</h3>
        <PostRows posts={published} scheduled={false} onDelete={setDeleting} />
      </section>

      <AlertDialog open={deleting !== null} onOpenChange={(open) => !open && !busy && setDeleting(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this post from Facebook?</AlertDialogTitle>
            <AlertDialogDescription>
              It is removed from {page.page?.name} with its reactions and comments. This cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <p className="line-clamp-4 whitespace-pre-wrap rounded-md border bg-muted/30 p-2 text-sm">{deleting?.message || '(no text)'}</p>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                if (deleting) void remove(deleting);
              }}
            >
              {busy && <Loader2 className="animate-spin" />}
              Delete from Facebook
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
