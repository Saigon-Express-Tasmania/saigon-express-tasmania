import { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Download, Loader2, RefreshCw, Sparkles, Square, Upload } from 'lucide-react';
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
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { configModel, loadFbConfig } from '@/lib/ai/scopes/facebook/data';
import { type ArchiveSync, type PageStatus, syncArchive } from '@/lib/facebook/page-api';
import {
  addPagePhoto,
  addPicture,
  describeCostEstimate,
  describePicture,
  loadSeedIndex,
  playbookModel,
  rewritePlaybook,
  type Undescribed,
  undescribedPictures,
} from '@/lib/facebook/seeds';
import { errorText, hobartText } from './shared';

type Tally = { added: number; known: number; ours: number; failed: number };
const EMPTY: Tally = { added: 0, known: 0, ours: 0, failed: 0 };

function tallyText(tally: Tally): string {
  return [
    `${tally.added} added`,
    tally.known ? `${tally.known} already seeds` : '',
    tally.ours ? `${tally.ours} made by us (skipped)` : '',
    tally.failed ? `${tally.failed} failed` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

function Step({ number, title, description, children }: { number: number; title: string; description: React.ReactNode; children: React.ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {number}. {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">{children}</CardContent>
    </Card>
  );
}

export function SeedsTab({ page }: { page: PageStatus | null }) {
  const [sync, setSync] = useState<ArchiveSync | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [tally, setTally] = useState<Tally | null>(null);
  const [undescribed, setUndescribed] = useState<Undescribed[] | null>(null);
  const [undescribedError, setUndescribedError] = useState<string | null>(null);
  const [seedModel, setSeedModel] = useState<string | null>(null);
  const [mainModel, setMainModel] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'describe' | 'playbook' | null>(null);
  const stopRef = useRef(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const loadUndescribed = useCallback(async () => {
    try {
      setUndescribed(await undescribedPictures());
      setUndescribedError(null);
    } catch (err) {
      setUndescribedError(errorText(err));
    }
  }, []);

  useEffect(() => {
    void loadUndescribed();
    loadFbConfig()
      .then((config) => setSeedModel(configModel(config, 'seed_model')))
      .catch(() => setSeedModel(null));
    playbookModel()
      .then(setMainModel)
      .catch(() => setMainModel(null));
  }, [loadUndescribed]);

  const runSync = async (full: boolean) => {
    setBusy('sync');
    try {
      const result = await syncArchive(full);
      setSync(result);
      toast.success(`Read ${result.fetched} posts since ${hobartText(result.since)}: ${result.added} new.`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const addPictures = async (what: string, items: Array<() => Promise<'added' | 'known' | 'ours'>>) => {
    setBusy(what);
    stopRef.current = false;
    const counts = { ...EMPTY };
    setTally(counts);
    try {
      for (const [index, item] of items.entries()) {
        if (stopRef.current) break;
        setProgress(`Picture ${index + 1} of ${items.length}…`);
        try {
          counts[await item()]++;
        } catch (err) {
          counts.failed++;
          console.warn('Could not add a picture', err);
          if (counts.failed === 1) toast.error(errorText(err));
        }
        setTally({ ...counts });
      }
      toast.success(`Pictures: ${tallyText(counts)}.`);
    } finally {
      setBusy(null);
      setProgress(null);
      void loadUndescribed();
    }
  };

  const fetchPhotos = async () => {
    if (!sync?.photos.length) return;
    const index = await loadSeedIndex();
    await addPictures(
      'photos',
      sync.photos.map((photo) => async () => (await addPagePhoto(photo.photoId, index)).status),
    );
  };

  const uploadPosters = async (files: FileList | null) => {
    if (!files?.length) return;
    const list = [...files].filter((file) => file.type.startsWith('image/'));
    const index = await loadSeedIndex();
    await addPictures(
      'upload',
      list.map((file) => async () => (await addPicture(file, { name: file.name, source: 'upload', index })).status),
    );
    if (fileRef.current) fileRef.current.value = '';
  };

  const describe = async () => {
    if (!undescribed?.length || !seedModel) return;
    setBusy('describe');
    stopRef.current = false;
    let cost = 0;
    let done = 0;
    let failed = 0;
    try {
      for (const picture of undescribed) {
        if (stopRef.current) break;
        setProgress(`Describing ${done + failed + 1} of ${undescribed.length} · $${cost.toFixed(3)} so far`);
        try {
          cost += await describePicture(picture, seedModel);
          done++;
        } catch (err) {
          failed++;
          if (failed === 1) toast.error(errorText(err));
          if (failed >= 3 && done === 0) break;
        }
      }
      toast.success(`Described ${done} picture${done === 1 ? '' : 's'} for $${cost.toFixed(2)}${failed ? `; ${failed} failed` : ''}.`);
    } finally {
      setBusy(null);
      setProgress(null);
      void loadUndescribed();
    }
  };

  const playbook = async () => {
    setBusy('playbook');
    setProgress('Claude is reading the old posts…');
    try {
      const result = await rewritePlaybook();
      toast.success(`Wrote the playbook from ${result.posts} posts for $${result.cost.toFixed(2)}.`);
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
      setProgress(null);
    }
  };

  const connected = Boolean(page?.connected);
  const estimate = undescribed && seedModel ? describeCostEstimate(seedModel, undescribed.length) : 0;

  return (
    <div className="space-y-4">
      {progress && (
        <div className="flex items-center gap-2 rounded-md border bg-muted/40 p-3 text-sm">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{progress}</span>
          {tally && <span className="text-muted-foreground">({tallyText(tally)})</span>}
          {(busy === 'photos' || busy === 'upload' || busy === 'describe') && (
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => (stopRef.current = true)}>
              <Square />
              Stop after this one
            </Button>
          )}
        </div>
      )}

      <Step
        number={1}
        title="Read the Page's posts"
        description="Saves the Page's posts with their reactions, comments and shares (free). The assistant learns what did well from them, and the playbook is written from them."
      >
        {!connected ? (
          <p className="text-muted-foreground">
            Connect the Facebook Page in <Link to="/settings" className="underline">Settings</Link> first.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            <Button size="sm" disabled={busy !== null} onClick={() => void runSync(false)}>
              {busy === 'sync' ? <Loader2 className="animate-spin" /> : <RefreshCw />}
              Read new posts
            </Button>
            <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => void runSync(true)}>
              Read the last 24 months
            </Button>
          </div>
        )}
        {sync && (
          <p className="text-muted-foreground">
            Read {sync.fetched} posts since {hobartText(sync.since)}; {sync.added} were new. {sync.photos.length} of their photos are not
            seeds yet.
          </p>
        )}
      </Step>

      <Step
        number={2}
        title="Add new pictures"
        description="Photos of those posts, and posters from your computer. Each is matched by its content, its Facebook photo id and its look, so nothing is added twice; images we made ourselves are skipped. Free."
      >
        <div className="flex flex-wrap gap-2">
          <Button size="sm" disabled={busy !== null || !sync?.photos.length} onClick={() => void fetchPhotos()}>
            {busy === 'photos' ? <Loader2 className="animate-spin" /> : <Download />}
            Add {sync?.photos.length ?? 0} photos from the Page
          </Button>
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => fileRef.current?.click()}>
            {busy === 'upload' ? <Loader2 className="animate-spin" /> : <Upload />}
            Upload posters…
          </Button>
          <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(event) => void uploadPosters(event.target.files)} />
        </div>
        {!sync && <p className="text-muted-foreground">Read the Page's posts first to find their new photos.</p>}
        {tally && !progress && <p className="text-muted-foreground">Last run: {tallyText(tally)}.</p>}
      </Step>

      <Step
        number={3}
        title="Describe new pictures"
        description="Claude looks at each new picture once and catalogues it (dishes, layout, colours, mood, whether it shows people). Paid; descriptions are never redone."
      >
        {undescribedError ? (
          <p className="text-destructive">{undescribedError}</p>
        ) : undescribed === null ? (
          <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
        ) : undescribed.length === 0 ? (
          <p className="text-muted-foreground">Every picture is described.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" disabled={busy !== null || !seedModel} onClick={() => setConfirm('describe')}>
              {busy === 'describe' ? <Loader2 className="animate-spin" /> : <Sparkles />}
              Describe {undescribed.length} picture{undescribed.length === 1 ? '' : 's'}
            </Button>
            <span className="text-muted-foreground">
              with {seedModel}, about ${estimate.toFixed(2)}
            </span>
          </div>
        )}
      </Step>

      <Step
        number={4}
        title="Rewrite the playbook"
        description="Claude reads the saved posts and writes the style guide the assistant and fbposter follow: voice, length, emoji, themes, what did well. Paid; it replaces the playbook, which you can also edit in Settings."
      >
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="outline" disabled={busy !== null} onClick={() => setConfirm('playbook')}>
            {busy === 'playbook' ? <Loader2 className="animate-spin" /> : <BookOpen />}
            Rewrite the playbook
          </Button>
          {mainModel && <span className="text-muted-foreground">with {mainModel}, about $0.20 to $0.60</span>}
        </div>
      </Step>

      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm === 'describe' ? `Describe ${undescribed?.length ?? 0} pictures?` : 'Rewrite the playbook?'}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm === 'describe'
                ? `Each picture is sent to ${seedModel} once. The estimate is about $${estimate.toFixed(2)} in all; you can stop at any time.`
                : `${mainModel} reads up to 180,000 characters of old posts and writes a new playbook, replacing the current one. It usually costs $0.20 to $0.60.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void (confirm === 'describe' ? describe() : playbook())}>
              {confirm === 'describe' ? 'Describe' : 'Rewrite'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
