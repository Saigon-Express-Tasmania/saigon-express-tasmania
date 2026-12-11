import { useCallback, useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RefreshTableButton } from '@/components/ui/refresh-table-button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAiAssistant } from '@/hooks/useAiAssistant';
import { loadPosts } from '@/lib/ai/scopes/facebook/data';
import type { PostRow } from '@/lib/ai/scopes/facebook/planning';
import type { PageStatus } from '@/lib/facebook/page-api';
import { PostCard } from './PostCard';
import { errorText } from './shared';

const FILTERS = {
  waiting: { label: 'Waiting for review', status: ['draft', 'failed', 'unknown', 'publishing'] },
  scheduled: { label: 'Scheduled', status: ['scheduled'] },
  published: { label: 'Published', status: ['published'] },
  rejected: { label: 'Rejected', status: ['rejected'] },
  all: { label: 'All', status: [] as string[] },
} as const;

type Filter = keyof typeof FILTERS;

export function DraftsTab({ page }: { page: PageStatus | null }) {
  const assistant = useAiAssistant();
  const [filter, setFilter] = useState<Filter>('waiting');
  const [posts, setPosts] = useState<PostRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      setPosts(await loadPosts({ status: [...FILTERS[filter].status], limit: 100 }));
      setError(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void load();
  }, [load]);

  const askAssistant = () => {
    assistant.setScope('facebook');
    assistant.setOpen(true);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={filter} onValueChange={(value) => setFilter(value as Filter)}>
          <SelectTrigger className="w-52">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {Object.entries(FILTERS).map(([key, value]) => (
              <SelectItem key={key} value={key}>
                {value.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <RefreshTableButton onClick={() => void load()} disabled={loading} />
        <Button variant="outline" className="ml-auto" onClick={askAssistant}>
          Write posts with the assistant
        </Button>
      </div>

      {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
      {loading && !posts.length ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Loader2 className="h-4 w-4 animate-spin" /> Loading…
        </p>
      ) : posts.length === 0 ? (
        <p className="rounded-md border p-6 text-center text-sm text-muted-foreground">
          {filter === 'waiting'
            ? 'No drafts are waiting. Ask the assistant (Facebook posts) for new ones, or run fbposter.'
            : 'Nothing here.'}
        </p>
      ) : (
        posts.map((post) => <PostCard key={`${post.id}:${post.updated_at}`} post={post} page={page} onChanged={() => void load()} />)
      )}
    </div>
  );
}
