import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, Search } from 'lucide-react';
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { hobartDay, latestTrends, loadResearch, loadSeedRows, type Research, type TrendSnapshot } from '@/lib/ai/scopes/facebook/data';
import type { SeedRow } from '@/lib/ai/scopes/facebook/planning';
import { runResearch } from '@/lib/ai/scopes/facebook/read-tools';
import { collectTrends } from '@/lib/facebook/read-api';
import { errorText, hobartText } from './shared';

const SEED_FILTERS = {
  all: 'All pictures',
  dish: 'Good dish pictures',
  style: 'Good style pictures',
  waiting: 'Not described yet',
  people: 'With people (never used)',
  skipped: 'Skipped',
} as const;
type SeedFilter = keyof typeof SEED_FILTERS;
const PAGE_SIZE = 60;

function matches(seed: SeedRow, filter: SeedFilter): boolean {
  const description = seed.description;
  switch (filter) {
    case 'dish':
      return Boolean(description?.good_dish && !description.has_people);
    case 'style':
      return Boolean(description?.good_style && !description.has_people);
    case 'waiting':
      return !description && !seed.skipped;
    case 'people':
      return Boolean(description?.has_people);
    case 'skipped':
      return Boolean(seed.skipped);
    default:
      return true;
  }
}

function TrendsCard() {
  const [snapshot, setSnapshot] = useState<TrendSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [collecting, setCollecting] = useState(false);

  const load = useCallback(async () => {
    try {
      setSnapshot(await latestTrends());
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const collect = async () => {
    setCollecting(true);
    try {
      const result = await collectTrends();
      const failed = Object.entries(result.sources).filter(([, source]) => source.status === 'failed');
      toast.success(`Collected ${result.count} trends.`);
      for (const [name, source] of failed) toast.warning(`${name}: ${source.message}`);
      await load();
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setCollecting(false);
    }
  };

  const bySource = useMemo(() => {
    const counts = new Map<string, number>();
    for (const item of snapshot?.items ?? []) counts.set(item.source, (counts.get(item.source) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => b[1] - a[1]);
  }, [snapshot]);

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="text-base">Search trends</CardTitle>
          <CardDescription>
            Free: the sources switched on in Settings → Blog & SEO (Google Trends, Google and Bing suggestions, Wikipedia, and more
            with their keys), seeded with our P1 keywords. The assistant collects new ones when they are more than a day old.
          </CardDescription>
        </div>
        <Button size="sm" variant="outline" disabled={collecting} onClick={() => void collect()}>
          {collecting ? <Loader2 className="animate-spin" /> : <RefreshCw />}
          Collect now
        </Button>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : !snapshot ? (
          <p className="text-muted-foreground">No trends yet.</p>
        ) : (
          <>
            <p>
              {snapshot.items.length} trends from {hobartText(snapshot.generated_at)} ({snapshot.origin}).
            </p>
            <p className="text-muted-foreground">{bySource.map(([source, count]) => `${source} ${count}`).join(' · ')}</p>
            <details>
              <summary className="cursor-pointer text-muted-foreground">Show the trends</summary>
              <ul className="mt-2 max-h-72 space-y-0.5 overflow-y-auto text-xs">
                {snapshot.items.map((item, index) => (
                  <li key={`${item.source}-${item.term}-${index}`}>
                    <span className="font-medium">{item.term}</span>{' '}
                    <span className="text-muted-foreground">
                      {item.source}
                      {item.region ? `, ${item.region}` : ''}
                      {item.growth != null ? `, ${Math.round(item.growth)}%` : ''}
                    </span>
                  </li>
                ))}
              </ul>
            </details>
          </>
        )}
      </CardContent>
    </Card>
  );
}

function ResearchCard() {
  const [research, setResearch] = useState<Research | null>(null);
  const [loading, setLoading] = useState(true);
  const [running, setRunning] = useState(false);
  const [asking, setAsking] = useState(false);

  useEffect(() => {
    loadResearch(hobartDay())
      .then(setResearch)
      .catch((err) => toast.error(errorText(err)))
      .finally(() => setLoading(false));
  }, []);

  const run = async () => {
    setRunning(true);
    try {
      const result = await runResearch({ refresh: Boolean(research), scope: 'facebook' });
      setResearch(result.research);
      toast.success(`Researched the web for $${result.costUsd.toFixed(2)}.`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setRunning(false);
    }
  };

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4">
        <div>
          <CardTitle className="text-base">Today's web research</CardTitle>
          <CardDescription>
            Hobart's forecast, food trends, local events and food days, found by Claude with web search. Kept for the day, so the
            assistant reuses it for free.
          </CardDescription>
        </div>
        <Button size="sm" variant="outline" disabled={running} onClick={() => setAsking(true)}>
          {running ? <Loader2 className="animate-spin" /> : <Search />}
          {research ? 'Research again' : 'Research now'}
        </Button>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : !research ? (
          <p className="text-muted-foreground">Not done yet today.</p>
        ) : (
          <>
            <p className="text-muted-foreground">
              {hobartText(research.created_at)} · {research.model} · ${Number(research.cost_usd).toFixed(2)}
            </p>
            <div className="max-h-96 overflow-y-auto whitespace-pre-wrap rounded-md border bg-muted/30 p-3">{research.notes}</div>
            {research.sources.length > 0 && (
              <details>
                <summary className="cursor-pointer text-muted-foreground">{research.sources.length} pages read</summary>
                <ul className="mt-2 space-y-0.5 text-xs">
                  {research.sources.map((source) => (
                    <li key={source.url} className="truncate">
                      <a href={source.url} target="_blank" rel="noreferrer noopener" className="underline">
                        {source.title || source.url}
                      </a>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </CardContent>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{research ? 'Research again today?' : 'Research the web now?'}</AlertDialogTitle>
            <AlertDialogDescription>
              Claude searches the web up to 8 times and reads the event pages from the Facebook posts settings. It usually costs about
              $0.10 to $0.40{research ? ', and replaces the notes above' : ''}.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void run()}>Research</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

function SeedsCard() {
  const [seeds, setSeeds] = useState<SeedRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<SeedFilter>('all');
  const [shown, setShown] = useState(PAGE_SIZE);

  useEffect(() => {
    loadSeedRows()
      .then(setSeeds)
      .catch((err) => toast.error(errorText(err)))
      .finally(() => setLoading(false));
  }, []);

  const filtered = useMemo(() => seeds.filter((seed) => matches(seed, filter)), [seeds, filter]);
  const counts = useMemo(
    () => ({
      described: seeds.filter((seed) => seed.description).length,
      dish: seeds.filter((seed) => matches(seed, 'dish')).length,
      style: seeds.filter((seed) => matches(seed, 'style')).length,
      waiting: seeds.filter((seed) => matches(seed, 'waiting')).length,
      noImage: seeds.filter((seed) => !seed.image_url).length,
    }),
    [seeds],
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Seed pictures</CardTitle>
        <CardDescription>
          Pictures from our old posts and posters, each described once. The assistant picks dish pictures to guide its drawings and
          style pictures for the look. Pictures with people are never used.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              {seeds.length} pictures · {counts.described} described · {counts.dish} dish · {counts.style} style · {counts.waiting} not
              described · {counts.noImage} without an image
            </p>
            <Select
              value={filter}
              onValueChange={(value) => {
                setFilter(value as SeedFilter);
                setShown(PAGE_SIZE);
              }}
            >
              <SelectTrigger className="w-64">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(SEED_FILTERS).map(([key, label]) => (
                  <SelectItem key={key} value={key}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6 lg:grid-cols-8">
              {filtered.slice(0, shown).map((seed) => {
                const description = seed.description;
                const title = description
                  ? `${seed.id}: ${description.shows}${description.dishes.length ? ` (${description.dishes.join(', ')})` : ''}`
                  : `${seed.id}: ${seed.skipped ?? 'not described yet'}`;
                return (
                  <figure key={seed.id} className="space-y-1" title={title}>
                    {seed.image_url ? (
                      <img src={seed.image_url} alt={description?.shows ?? seed.id} className="aspect-square w-full rounded-md border object-cover" loading="lazy" />
                    ) : (
                      <div className="flex aspect-square items-center justify-center rounded-md border text-center text-[10px] text-muted-foreground">
                        no image
                      </div>
                    )}
                    <figcaption className="truncate text-[11px] text-muted-foreground">
                      {description ? description.dishes[0] ?? description.kind : seed.id}
                    </figcaption>
                  </figure>
                );
              })}
            </div>
            {filtered.length > shown && (
              <Button size="sm" variant="outline" onClick={() => setShown((count) => count + PAGE_SIZE)}>
                Show more ({filtered.length - shown} left)
              </Button>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

export function SourcesTab() {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 lg:grid-cols-2">
        <TrendsCard />
        <ResearchCard />
      </div>
      <SeedsCard />
    </div>
  );
}
