import { useEffect, useId, useState } from 'react';
import { KeyRound, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { getAiConfig, saveAiConfig, type AiConfig, type ProviderStatus } from '@/lib/ai/api';
import { IMAGE_MODELS } from '@/lib/ai/models';

type Provider = 'anthropic' | 'gemini';

const PROVIDERS: Record<Provider, { label: string; placeholder: string; use: string; field: 'anthropicKey' | 'geminiKey' }> = {
  anthropic: {
    label: 'Anthropic API key',
    placeholder: 'sk-ant-…',
    use: 'Runs the chat, image checks and web research (Claude). Create one in the Claude Console under API keys.',
    field: 'anthropicKey',
  },
  gemini: {
    label: 'Gemini API key',
    placeholder: 'AIza…',
    use: 'Draws product photos and Facebook post images. Create one in Google AI Studio.',
    field: 'geminiKey',
  },
};

function statusText(status: ProviderStatus | undefined): string {
  if (!status?.set) return 'Not set';
  if (status.source === 'env') return `Set on the server (environment) ${status.hint ?? ''}`.trim();
  const saved = status.updatedAt
    ? ` · saved ${new Date(status.updatedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`
    : '';
  return `Set ${status.hint ?? ''}${saved}`;
}

function KeyField({
  provider,
  status,
  busy,
  onSave,
  onClear,
}: {
  provider: Provider;
  status: ProviderStatus | undefined;
  busy: boolean;
  onSave: (key: string) => Promise<boolean>;
  onClear: () => void;
}) {
  const id = useId();
  const [draft, setDraft] = useState('');
  const meta = PROVIDERS[provider];
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Label htmlFor={id}>{meta.label}</Label>
        <span className={status?.set ? 'text-xs text-emerald-700' : 'text-xs text-muted-foreground'}>
          {statusText(status)}
        </span>
      </div>
      <form
        className="flex gap-2"
        onSubmit={async (event) => {
          event.preventDefault();
          if (await onSave(draft.trim())) setDraft('');
        }}
      >
        <Input
          id={id}
          type="password"
          autoComplete="off"
          spellCheck={false}
          placeholder={status?.set ? 'Enter a new key to replace it' : meta.placeholder}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          disabled={busy}
        />
        <Button type="submit" disabled={busy || draft.trim().length < 10}>
          {busy ? <Loader2 className="animate-spin" /> : null}
          Test and save
        </Button>
        {status?.source === 'db' && (
          <Button type="button" variant="outline" disabled={busy} onClick={onClear}>
            Clear
          </Button>
        )}
      </form>
      <p className="text-xs text-muted-foreground">{meta.use}</p>
    </div>
  );
}

/** Keys for the AI assistant. They are stored server-side (public.ai_settings), never in `settings`. */
export function AiSettingsCard() {
  const [config, setConfig] = useState<AiConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<Provider | 'image' | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    getAiConfig()
      .then((result) => {
        if (!cancelled) setConfig(result);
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

  const save = async (what: Provider | 'image', changes: Parameters<typeof saveAiConfig>[0], done: string) => {
    setBusy(what);
    try {
      setConfig(await saveAiConfig(changes));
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

  return (
    <Card className="flex-shrink-0">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-5 w-5" />
          AI assistant
        </CardTitle>
        <CardDescription>
          Keys for the AI assistant in the header. Each key is tested before it is saved. Keys are kept on the server
          (not in the settings table above), are never sent back to the browser, and only the last 4 characters are
          shown.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {loading ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : (
          <>
            {loadError && (
              <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                Could not load the AI settings: {loadError}. Has the admin-ai function been deployed?
              </p>
            )}
            {(['anthropic', 'gemini'] as const).map((provider) => (
              <KeyField
                key={provider}
                provider={provider}
                status={config?.[provider]}
                busy={busy === provider}
                onSave={(key) =>
                  save(provider, { [PROVIDERS[provider].field]: key }, `${PROVIDERS[provider].label} saved.`)
                }
                onClear={() => {
                  if (!window.confirm(`Remove the saved ${PROVIDERS[provider].label}?`)) return;
                  void save(provider, { [PROVIDERS[provider].field]: null }, `${PROVIDERS[provider].label} removed.`);
                }}
              />
            ))}
            <div className="space-y-2">
              <Label>Image model</Label>
              <Select
                value={config?.imageModel ?? IMAGE_MODELS[0].id}
                disabled={busy !== null || !config}
                onValueChange={(imageModel) => void save('image', { imageModel }, 'Image model saved.')}
              >
                <SelectTrigger className="w-full sm:w-80">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {IMAGE_MODELS.map((model) => (
                    <SelectItem key={model.id} value={model.id}>
                      {model.label} · about ${model.price.toFixed(3)} per photo
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}
