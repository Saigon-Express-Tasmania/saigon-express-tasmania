import { useEffect, useId, useState } from 'react';
import { Loader2, Newspaper } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { getAiConfig, saveAiConfig, type AiConfig, type SeoKeyStatus } from '@/lib/ai/api';
import {
  DEFAULT_SEO_CONFIG,
  PHOTO_PROVIDERS,
  TREND_SOURCES,
  type PhotoProvider,
  type SeoConfig,
  type SeoKeyName,
  type TrendSourceName,
} from '../../../../supabase/functions/_shared/seo/config.ts';
import { PROVIDER_LABEL } from '../../../../supabase/functions/_shared/seo/stock-photos.ts';
import { keyStatusText } from './aiKeyStatus';
import { SettingsSection, SettingsSubsection, type SectionStatus } from './SettingsSection';

const KEY_HELP: Record<SeoKeyName, { use: string; placeholder: string; multiline?: boolean }> = {
  pexels: { use: 'Stock photos for blog posts. Free key at pexels.com/api.', placeholder: 'Pexels API key' },
  unsplash: {
    use: 'Stock photos (hotlinked, as Unsplash requires). Free "access key" of an app at unsplash.com/developers.',
    placeholder: 'Unsplash access key',
  },
  pixabay: { use: 'Stock photos. Free key at pixabay.com/api/docs.', placeholder: 'Pixabay API key' },
  youtube: {
    use: 'Trends: new popular videos for the searches below. A Google Cloud API key with the YouTube Data API v3 enabled.',
    placeholder: 'AIza…',
  },
  pinterest: { use: 'Trends: Pinterest food trends in Australia. A Pinterest app access token.', placeholder: 'pina_…' },
  google: {
    use: 'Trends from Search Console and keyword volumes from Google Ads. Paste the whole JSON key of a Google Cloud service account, and add its email as a user in Search Console (and in Google Ads).',
    placeholder: '{ "type": "service_account", … }',
    multiline: true,
  },
  googleAdsToken: {
    use: 'Usually leave empty: Google no longer asks for one once the Cloud project has Basic access (docs/seo/README.md). Only for an older setup that still uses a token.',
    placeholder: 'Developer token',
  },
};

const KEY_ORDER: SeoKeyName[] = ['pexels', 'unsplash', 'pixabay', 'google', 'googleAdsToken', 'youtube', 'pinterest'];

const TREND_LABEL: Record<TrendSourceName, string> = {
  google_ads: 'Google Ads (volumes and growth)',
  search_console: 'Search Console (our own searches)',
  google_trends: 'Google Trends (daily, Australia)',
  google_suggest: 'Google suggestions',
  bing_suggest: 'Bing suggestions',
  wikipedia: 'Wikipedia page views',
  youtube: 'YouTube',
  pinterest: 'Pinterest',
};

function SecretField({
  name,
  status,
  busy,
  onSave,
  onClear,
}: {
  name: SeoKeyName;
  status: SeoKeyStatus | undefined;
  busy: boolean;
  onSave: (key: string) => Promise<boolean>;
  onClear: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const help = KEY_HELP[name];
  const placeholder = status?.set ? 'Enter a new key to replace it' : help.placeholder;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Label htmlFor={id}>{status?.label ?? name}</Label>
        <span className={status?.set ? 'text-xs text-emerald-700 dark:text-emerald-400' : 'text-xs text-muted-foreground'}>
          {keyStatusText(status)}
        </span>
      </div>
      <form
        className={help.multiline ? 'space-y-2' : 'flex gap-2'}
        onSubmit={async (event) => {
          event.preventDefault();
          if (await onSave(draft.trim())) setDraft('');
        }}
      >
        {help.multiline ? (
          <Textarea
            id={id}
            rows={3}
            autoComplete="off"
            spellCheck={false}
            className="font-mono text-xs"
            placeholder={placeholder}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={busy}
          />
        ) : (
          <Input
            id={id}
            type="password"
            autoComplete="off"
            spellCheck={false}
            placeholder={placeholder}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            disabled={busy}
          />
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy || draft.trim().length < 10}>
            {busy ? <Loader2 className="animate-spin" /> : null}
            Test and save
          </Button>
          {status?.source === 'db' && (
            <Button type="button" variant="outline" disabled={busy} onClick={onClear}>
              Clear
            </Button>
          )}
        </div>
      </form>
      <p className="text-xs text-muted-foreground">{help.use}</p>
    </div>
  );
}

const lines = (list: string[]) => list.join('\n');
const fromLines = (text: string) =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

function toggle<T extends string>(list: T[], value: T, on: boolean, order: readonly T[]): T[] {
  const set = new Set(list);
  if (on) set.add(value);
  else set.delete(value);
  return order.filter((item) => set.has(item));
}

/** Options as edited: the lists are text (one per line) until saved. */
type Draft = Omit<SeoConfig, 'trendSearches' | 'wikipediaPages' | 'videoSearches'> & {
  trendSearches: string;
  wikipediaPages: string;
  videoSearches: string;
};

const toDraft = (config: SeoConfig): Draft => ({
  ...config,
  trendSearches: lines(config.trendSearches),
  wikipediaPages: lines(config.wikipediaPages),
  videoSearches: lines(config.videoSearches),
});

/**
 * Keys and options for blog writing and SEO: stock photo libraries, trend sources and Google. Like
 * the AI keys, they are kept on the server (public.ai_settings) through the admin-ai function,
 * never in the settings table that every website visitor can read.
 */
export function BlogSeoSettingsCard() {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(DEFAULT_SEO_CONFIG));
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<SeoKeyName | 'options' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAiConfig()
      .then((result) => {
        if (cancelled) return;
        setConfig(result);
        if (result.seo) setDraft(toDraft(result.seo.config));
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = async (what: SeoKeyName | 'options', changes: Parameters<typeof saveAiConfig>[0], done: string) => {
    setBusy(what);
    try {
      const result = await saveAiConfig(changes);
      setConfig(result);
      if (what === 'options' && result.seo) setDraft(toDraft(result.seo.config));
      setLoadError(null);
      toast.success(done);
      return true;
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((prev) => ({ ...prev, [key]: value }));
  const seo = config?.seo;
  const disabled = busy !== null || !seo;

  const saveOptions = () => {
    const seoConfig: SeoConfig = {
      ...draft,
      trendSearches: fromLines(draft.trendSearches),
      wikipediaPages: fromLines(draft.wikipediaPages),
      videoSearches: fromLines(draft.videoSearches),
    };
    void save('options', { seoConfig }, 'Blog & SEO options saved.');
  };

  const keysSet = seo ? KEY_ORDER.filter((name) => seo.keys[name]?.set).length : 0;
  const unsavedOptions = !!seo && JSON.stringify(draft) !== JSON.stringify(toDraft(seo.config));
  const status: SectionStatus[] = loading
    ? []
    : loadError || !seo
      ? [{ text: 'Could not load', kind: 'error' }]
      : [
          { text: `${keysSet} of ${KEY_ORDER.length} keys`, kind: keysSet ? 'ok' : 'off' },
          unsavedOptions && { text: 'Unsaved options', kind: 'warn' },
        ];

  return (
    <SettingsSection
      id="blog"
      title="Blog & SEO"
      summary="Photo libraries, trend sources and Google, for the blog writer and the keyword list."
      icon={Newspaper}
      tone="blue"
      status={status}
    >
      <div className="space-y-4">
        <p className="max-w-3xl text-sm text-muted-foreground">
          Used by the automation, the AI assistant&apos;s Blog scope, the SEO keywords page and the command-line blog
          generator. Keys are tested before they are saved, kept on the server and never sent back to the browser.
          Sources without a key are skipped; Openverse, Wikimedia, Google Trends, the suggestions and Wikipedia need
          none.
        </p>
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : loadError || !seo ? (
          <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
            Could not load the Blog &amp; SEO settings{loadError ? `: ${loadError}` : ''}. Has the latest admin-ai
            function been deployed?
          </p>
        ) : (
          <>
            <SettingsSubsection id="blog.keys" title="Keys" note={`${keysSet} of ${KEY_ORDER.length} saved`}>
              {KEY_ORDER.map((name) => (
                <SecretField
                  key={name}
                  name={name}
                  status={seo.keys[name]}
                  busy={busy === name}
                  onSave={(value) => save(name, { seoKeys: { [name]: value } }, `${seo.keys[name]?.label ?? name} saved.`)}
                  onClear={() => {
                    const label = seo.keys[name]?.label ?? name;
                    if (!window.confirm(`Remove the saved ${label}?`)) return;
                    void save(name, { seoKeys: { [name]: null } }, `${label} removed.`);
                  }}
                />
              ))}
            </SettingsSubsection>

            <SettingsSubsection
              id="blog.options"
              title="Options"
              note={unsavedOptions ? 'Unsaved changes' : seo.configSaved ? undefined : 'Defaults until saved'}
            >
              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Photo sources</legend>
                <div className="grid gap-2 sm:grid-cols-3">
                  {PHOTO_PROVIDERS.map((provider: PhotoProvider) => (
                    <label key={provider} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={draft.photoProviders.includes(provider)}
                        disabled={disabled}
                        onCheckedChange={(on) =>
                          set('photoProviders', toggle(draft.photoProviders, provider, on === true, PHOTO_PROVIDERS))
                        }
                      />
                      {provider === 'catalogue' ? 'Our product photos' : PROVIDER_LABEL[provider]}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label htmlFor="seo-unsplash-app">Unsplash app name</Label>
                  <Input
                    id="seo-unsplash-app"
                    value={draft.unsplashAppName}
                    disabled={disabled}
                    onChange={(e) => set('unsplashAppName', e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">Used in the credit links Unsplash requires.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-web-searches">Web searches per assistant step</Label>
                  <Input
                    id="seo-web-searches"
                    type="number"
                    min={1}
                    max={10}
                    value={draft.webSearchMaxUses}
                    disabled={disabled}
                    onChange={(e) => set('webSearchMaxUses', Math.min(10, Math.max(1, Number(e.target.value) || 1)))}
                  />
                  <p className="text-xs text-muted-foreground">US$0.01 each, plus the pages read.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-ads-customer">Google Ads customer id</Label>
                  <Input
                    id="seo-ads-customer"
                    inputMode="numeric"
                    placeholder="123-456-7890"
                    value={draft.googleAdsCustomerId}
                    disabled={disabled}
                    onChange={(e) => set('googleAdsCustomerId', e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-ads-login">Google Ads manager (login) id</Label>
                  <Input
                    id="seo-ads-login"
                    inputMode="numeric"
                    placeholder="Only when reached through a manager account"
                    value={draft.googleAdsLoginCustomerId}
                    disabled={disabled}
                    onChange={(e) => set('googleAdsLoginCustomerId', e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-ads-location">Search volumes counted in</Label>
                  <Input
                    id="seo-ads-location"
                    placeholder="Tasmania"
                    value={draft.googleAdsLocation}
                    disabled={disabled}
                    onChange={(e) => set('googleAdsLocation', e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-domain">Site domain (Search Console)</Label>
                  <Input
                    id="seo-domain"
                    placeholder="saigonexpress.com.au"
                    value={draft.siteDomain}
                    disabled={disabled}
                    onChange={(e) => set('siteDomain', e.target.value)}
                  />
                </div>
              </div>

              <fieldset className="space-y-2">
                <legend className="text-sm font-medium">Trend sources</legend>
                <div className="grid gap-2 sm:grid-cols-2">
                  {TREND_SOURCES.map((source) => (
                    <label key={source} className="flex items-center gap-2 text-sm">
                      <Checkbox
                        checked={draft.trendSources.includes(source)}
                        disabled={disabled}
                        onCheckedChange={(on) =>
                          set('trendSources', toggle(draft.trendSources, source, on === true, TREND_SOURCES))
                        }
                      />
                      {TREND_LABEL[source]}
                    </label>
                  ))}
                </div>
              </fieldset>

              <div className="grid gap-4 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="seo-trend-searches">Extra suggestion searches</Label>
                  <Textarea
                    id="seo-trend-searches"
                    rows={5}
                    value={draft.trendSearches}
                    disabled={disabled}
                    onChange={(e) => set('trendSearches', e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">One per line, typed next to our own keywords.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-wikipedia">Wikipedia pages</Label>
                  <Textarea
                    id="seo-wikipedia"
                    rows={5}
                    value={draft.wikipediaPages}
                    disabled={disabled}
                    onChange={(e) => set('wikipediaPages', e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">English page titles, e.g. Bánh_mì.</p>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="seo-videos">YouTube searches</Label>
                  <Textarea
                    id="seo-videos"
                    rows={5}
                    value={draft.videoSearches}
                    disabled={disabled}
                    onChange={(e) => set('videoSearches', e.target.value)}
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <Button variant="outline" disabled={disabled} onClick={() => setDraft(toDraft(seo.config))}>
                  Undo edits
                </Button>
                <Button disabled={disabled} onClick={saveOptions}>
                  {busy === 'options' ? <Loader2 className="animate-spin" /> : null}
                  Save options
                </Button>
              </div>
            </SettingsSubsection>
          </>
        )}
      </div>
    </SettingsSection>
  );
}
