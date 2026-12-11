import { useEffect, useId, useState } from 'react';
import { Loader2, Megaphone } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { CHAT_MODELS } from '@/lib/ai/models';
import { DEFAULT_MODELS, type FbConfig, type FbConfigKey, loadFbConfig, saveFbConfig } from '@/lib/ai/scopes/facebook/data';

type TextKey = Extract<FbConfigKey, 'facebook_brief' | 'playbook' | 'event_pages' | 'trend_keywords'>;
type ModelKey = keyof typeof DEFAULT_MODELS;

const TEXTS: Array<{ key: TextKey; label: string; help: string; rows: number }> = [
  {
    key: 'facebook_brief',
    label: 'Facebook brief',
    help: 'How our Facebook posts should sound and what they may say. Empty: the brief in fbposter/brand/facebook-brief.md is used.',
    rows: 8,
  },
  {
    key: 'playbook',
    label: 'Playbook',
    help: 'The style guide learned from our old posts (Facebook posts → Update seeds rewrites it). You can edit it.',
    rows: 10,
  },
  {
    key: 'event_pages',
    label: 'Event pages',
    help: 'Up to 5 web pages listing Hobart events, one per line. The day’s web research reads them.',
    rows: 4,
  },
  {
    key: 'trend_keywords',
    label: 'Trend keywords',
    help: 'Searches whose Google and Bing suggestions are collected as trends, one per line. The keyword tool refreshes them when it uploads.',
    rows: 6,
  },
];

const MODELS: Array<{ key: ModelKey; label: string; help: string }> = [
  { key: 'research_model', label: 'Web research', help: 'Searches the web once a day.' },
  { key: 'check_model', label: 'Checks and playbook', help: 'Checks every image, and writes the playbook.' },
  { key: 'seed_model', label: 'Describing pictures', help: 'Catalogues each new seed picture once.' },
];

/** Shows a stored list (a JSON array or lines) as lines. */
function asLines(value: string | undefined): string {
  if (!value) return '';
  try {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed.map(String).join('\n');
  } catch {
    // Already lines.
  }
  return value;
}

/** What the Facebook posts (assistant and fbposter) are written from. Admins only (public.fb_config). */
export function FacebookPostsCard() {
  const baseId = useId();
  const [saved, setSaved] = useState<FbConfig>({});
  const [draft, setDraft] = useState<FbConfig>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    loadFbConfig()
      .then((config) => {
        const shown = { ...config, event_pages: asLines(config.event_pages), trend_keywords: asLines(config.trend_keywords) };
        setSaved(shown);
        setDraft(shown);
      })
      .catch((err: unknown) => setLoadError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  }, []);

  const changed = (Object.keys(draft) as FbConfigKey[]).filter((key) => (draft[key] ?? '') !== (saved[key] ?? ''));

  const save = async () => {
    setSaving(true);
    try {
      const values = Object.fromEntries(changed.map((key) => [key, (draft[key] ?? '').trim()])) as FbConfig;
      await saveFbConfig(values);
      setSaved((previous) => ({ ...previous, ...values }));
      setDraft((previous) => ({ ...previous, ...values }));
      toast.success('Facebook posts settings saved.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const set = (key: FbConfigKey, value: string) => setDraft((previous) => ({ ...previous, [key]: value }));

  return (
    <Card className="flex-shrink-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Megaphone className="h-5 w-5" />
          Facebook posts
        </CardTitle>
        <CardDescription>
          What the AI assistant’s Facebook posts and fbposter are written from. Both read these settings.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5 text-sm">
        {loading ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : loadError ? (
          <p className="rounded-md bg-destructive/10 p-3 text-destructive">
            Could not load the settings: {loadError}. Has the Facebook posts migration been pushed?
          </p>
        ) : (
          <>
            {TEXTS.map((field) => (
              <div key={field.key} className="space-y-1">
                <Label htmlFor={`${baseId}-${field.key}`}>{field.label}</Label>
                <Textarea
                  id={`${baseId}-${field.key}`}
                  rows={field.rows}
                  className="font-mono text-xs"
                  value={draft[field.key] ?? ''}
                  onChange={(event) => set(field.key, event.target.value)}
                />
                <p className="text-xs text-muted-foreground">{field.help}</p>
              </div>
            ))}

            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              {MODELS.map((field) => (
                <div key={field.key} className="space-y-1">
                  <Label>{field.label}</Label>
                  <Select value={draft[field.key] || DEFAULT_MODELS[field.key]} onValueChange={(value) => set(field.key, value)}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {CHAT_MODELS.map((model) => (
                        <SelectItem key={model.id} value={model.id}>
                          {model.label}
                          {model.id === DEFAULT_MODELS[field.key] ? ' (default)' : ''}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <p className="text-xs text-muted-foreground">{field.help}</p>
                </div>
              ))}
              <div className="space-y-1">
                <Label>Image shape</Label>
                <Select value={draft.default_shape || 'square'} onValueChange={(value) => set('default_shape', value)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="square">Square 1080×1080</SelectItem>
                    <SelectItem value="portrait">Portrait 1080×1350</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Unless a post asks for another.</p>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              {changed.length > 0 && (
                <Button variant="ghost" disabled={saving} onClick={() => setDraft(saved)}>
                  Undo changes
                </Button>
              )}
              <Button disabled={saving || changed.length === 0} onClick={() => void save()}>
                {saving && <Loader2 className="animate-spin" />}
                Save
              </Button>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
