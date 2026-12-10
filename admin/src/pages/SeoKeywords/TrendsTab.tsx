import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Loader2, RefreshCw, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { refreshTrends } from '@/lib/ai/seo-api';
import supabase from '@/lib/supabase/client';
import { trimTrends, type TrendItem } from '../../../../supabase/functions/_shared/seo/keywords.ts';

type SourceStatus = { status?: string; count?: number; message?: string };
type TrendRun = {
  id: number;
  created_at: string;
  origin: string;
  sources: Record<string, SourceStatus>;
  item_count: number;
};

const ALL = 'all';

function when(iso: string): string {
  return new Date(iso).toLocaleString('en-AU', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function statusClass(status?: string): string {
  if (status === 'ok') return 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200';
  if (status === 'skipped') return 'bg-muted text-muted-foreground';
  return 'bg-destructive/10 text-destructive';
}

/** Trend runs (public.seo_trend_runs / seo_trend_items): what people search now, from the free and keyed sources. */
export function TrendsTab() {
  const [runs, setRuns] = useState<TrendRun[]>([]);
  const [runId, setRunId] = useState<number | null>(null);
  const [items, setItems] = useState<TrendItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [source, setSource] = useState(ALL);
  const [search, setSearch] = useState('');
  const [trimmed, setTrimmed] = useState(true);

  const loadRuns = useCallback(async (select?: number) => {
    const { data, error: runsError } = await supabase
      .from('seo_trend_runs')
      .select('id, created_at, origin, sources, item_count')
      .order('created_at', { ascending: false })
      .limit(30);
    if (runsError) throw new Error(runsError.message);
    const list = (data ?? []) as TrendRun[];
    setRuns(list);
    setRunId(select ?? list[0]?.id ?? null);
    return list;
  }, []);

  useEffect(() => {
    loadRuns()
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, [loadRuns]);

  useEffect(() => {
    if (runId == null) {
      setItems([]);
      return;
    }
    let cancelled = false;
    supabase
      .from('seo_trend_items')
      .select('term, source, region, volume, period, growth, growth_year, url, note, date')
      .eq('run_id', runId)
      .limit(5000)
      .then(({ data, error: itemsError }) => {
        if (cancelled) return;
        if (itemsError) setError(itemsError.message);
        else setItems((data ?? []) as TrendItem[]);
      });
    return () => {
      cancelled = true;
    };
  }, [runId]);

  const run = runs.find((r) => r.id === runId) ?? null;
  const sources = useMemo(() => [...new Set(items.map((item) => item.source))].sort(), [items]);
  const shown = useMemo(() => {
    const query = search.trim().toLowerCase();
    return (trimmed ? trimTrends(items, 40) : items).filter(
      (item) => (source === ALL || item.source === source) && (!query || item.term.toLowerCase().includes(query)),
    );
  }, [items, trimmed, source, search]);

  const refresh = async () => {
    setRefreshing(true);
    try {
      const result = await refreshTrends();
      toast.success(`Collected ${result.itemCount} trends.`);
      await loadRuns(result.runId);
      setError(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>Trends</CardTitle>
          <CardDescription>
            What people search and read now, for post ideas. Signals, not facts: most are not about food. The command
            line (<code>npm run seo:keywords -- trends</code>) saves runs here too. Sources and keys are set in Settings →
            Blog &amp; SEO.
          </CardDescription>
        </div>
        <Button onClick={() => void refresh()} disabled={refreshing}>
          {refreshing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          {refreshing ? 'Collecting (a minute or two)…' : 'Refresh trends'}
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : !run ? (
          <p className="text-sm text-muted-foreground">No trends collected yet. Refresh to collect the first run.</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Select value={String(run.id)} onValueChange={(v) => setRunId(Number(v))}>
                <SelectTrigger className="w-72" aria-label="Run">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {runs.map((r) => (
                    <SelectItem key={r.id} value={String(r.id)}>
                      {when(r.created_at)} · {r.item_count} items · {r.origin}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Select value={source} onValueChange={setSource}>
                <SelectTrigger className="w-44" aria-label="Source">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All sources</SelectItem>
                  {sources.map((name) => (
                    <SelectItem key={name} value={name}>
                      {name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <div className="relative w-full max-w-xs">
                <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input className="pl-8" placeholder="Search terms" value={search} onChange={(e) => setSearch(e.target.value)} />
              </div>
              <label className="flex items-center gap-1.5 text-sm">
                <Checkbox checked={trimmed} onCheckedChange={(on) => setTrimmed(on === true)} />
                Best 40 per source, no repeats
              </label>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {Object.entries(run.sources ?? {}).map(([name, s]) => (
                <span
                  key={name}
                  title={s.message ?? ''}
                  className={`rounded-full px-2 py-0.5 text-xs font-medium ${statusClass(s.status)}`}
                >
                  {name}: {s.status ?? '?'}
                  {s.count != null ? ` (${s.count})` : ''}
                </span>
              ))}
            </div>

            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-sm">
                <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Term</th>
                    <th className="px-3 py-2 font-medium">Source</th>
                    <th className="px-3 py-2 font-medium">Region</th>
                    <th className="px-3 py-2 text-right font-medium">Volume</th>
                    <th className="px-3 py-2 text-right font-medium">Growth</th>
                    <th className="px-3 py-2 font-medium">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-3 py-6 text-center text-muted-foreground">
                        No trends match.
                      </td>
                    </tr>
                  ) : (
                    shown.map((item, index) => (
                      <tr key={`${item.source}-${item.term}-${index}`} className="border-t align-top">
                        <td className="px-3 py-2 font-medium">
                          {item.url && /^https:\/\//.test(item.url) ? (
                            <a href={item.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 hover:underline">
                              {item.term}
                              <ExternalLink className="h-3 w-3" />
                            </a>
                          ) : (
                            item.term
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <Badge variant="outline">{item.source}</Badge>
                        </td>
                        <td className="px-3 py-2 text-xs">{item.region ?? '—'}</td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {item.volume != null ? `${Math.round(item.volume).toLocaleString('en-AU')}${item.period ? ` / ${item.period}` : ''}` : '—'}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {item.growth != null ? `${item.growth >= 0 ? '+' : ''}${Math.round(item.growth)}%` : '—'}
                          {item.growth_year != null && (
                            <div className="text-xs text-muted-foreground">
                              {item.growth_year >= 0 ? '+' : ''}
                              {Math.round(item.growth_year)}% on last year
                            </div>
                          )}
                        </td>
                        <td className="max-w-sm px-3 py-2 text-xs text-muted-foreground">{item.note ?? ''}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted-foreground">{shown.length} shown of {items.length} in this run.</p>
          </>
        )}
      </CardContent>
    </Card>
  );
}
