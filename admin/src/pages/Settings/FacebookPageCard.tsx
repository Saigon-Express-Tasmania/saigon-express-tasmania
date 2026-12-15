import { useEffect, useId, useState } from 'react';
import { Facebook, Loader2 } from 'lucide-react';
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
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  connectPage,
  disconnectPage,
  getPageStatus,
  type PageChoice,
  type PageStatus,
  setGraphVersion,
} from '@/lib/facebook/page-api';
import { SettingsSection, type SectionStatus } from './SettingsSection';

const NEEDED = ['pages_show_list', 'pages_read_engagement', 'pages_manage_posts'];

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function tokenText(status: PageStatus): string {
  if (status.tokenError) return `Could not check the token: ${status.tokenError}`;
  const token = status.token;
  if (!token) return 'Not checked';
  if (!token.available) return 'Not valid any more: connect again';
  const expiry = token.neverExpires
    ? 'never expires'
    : token.expiresAt
      ? `expires ${new Date(token.expiresAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`
      : 'expiry unknown';
  const missing = token.missingScopes?.length ? `; missing ${token.missingScopes.join(', ')}` : '';
  return `Valid, ${expiry}${missing}`;
}

/**
 * Connects the Facebook Page the posts go to. The App Secret and the Page token are kept on the
 * server (public.fb_settings, service role only) and never come back to the browser.
 */
export function FacebookPageCard() {
  const ids = { app: useId(), secret: useId(), token: useId(), version: useId() };
  const [status, setStatus] = useState<PageStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [appId, setAppId] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [userToken, setUserToken] = useState('');
  const [choices, setChoices] = useState<PageChoice[] | null>(null);
  const [pageId, setPageId] = useState('');
  const [version, setVersion] = useState('');
  const [disconnecting, setDisconnecting] = useState(false);
  const [forgetApp, setForgetApp] = useState(false);

  const show = (next: PageStatus) => {
    setStatus(next);
    setAppId(next.appId ?? '');
    setVersion(next.graphVersionSaved ? next.graphVersion : '');
  };

  useEffect(() => {
    getPageStatus()
      .then(show)
      .catch((err) => setLoadError(errorText(err)))
      .finally(() => setLoading(false));
  }, []);

  const connect = async (chosen?: string) => {
    setBusy('connect');
    try {
      const result = await connectPage({
        appId: appId.trim() || undefined,
        appSecret: appSecret.trim() || undefined,
        userToken: userToken.trim(),
        pageId: chosen,
      });
      if ('choose' in result) {
        setChoices(result.choose);
        setPageId(result.choose.find((choice) => choice.canPost)?.id ?? '');
        toast.info('This account manages several Pages: pick the one to post to.');
        return;
      }
      show(result);
      setChoices(null);
      setAppSecret('');
      setUserToken('');
      setLoadError(null);
      toast.success(`Connected to ${result.page?.name}.`);
    } catch (err) {
      toast.error(errorText(err), { duration: 15_000 });
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      show(await disconnectPage(forgetApp));
      toast.success('Disconnected.');
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
      setDisconnecting(false);
    }
  };

  const saveVersion = async (value: string | null) => {
    setBusy('version');
    try {
      show(await setGraphVersion(value));
      toast.success(value ? `Graph API ${value} saved.` : 'Using the default Graph API version.');
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      setBusy(null);
    }
  };

  const tokenGood = !!status?.token?.available && !status.token.missingScopes?.length;
  const chip: SectionStatus = loading
    ? null
    : loadError
      ? { text: 'Could not check', kind: 'error' }
      : !status?.connected
        ? { text: 'Not connected', kind: 'warn' }
        : tokenGood
          ? { text: 'Connected', kind: 'ok' }
          : { text: 'Check the token', kind: 'error' };

  return (
    <SettingsSection
      id="facebook.page"
      title="Facebook Page"
      summary={status?.connected ? `Posts are published to ${status.page?.name}.` : 'The Page our posts are published to.'}
      icon={Facebook}
      tone="indigo"
      status={chip}
    >
      <div className="space-y-6 text-sm">
        <p className="max-w-3xl text-muted-foreground">
          The App Secret and the Page token are kept on the server, never in the General settings and never sent back to
          the browser. Only a person publishes: the AI assistant cannot.
        </p>
        {loading ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading…
          </p>
        ) : (
          <>
            {loadError && (
              <p className="rounded-md bg-destructive/10 p-3 text-destructive">
                Could not check the Page: {loadError}
              </p>
            )}
            {status?.connected && (
              <div className="space-y-3">
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                  <dt className="text-muted-foreground">Page</dt>
                  <dd className="font-medium">
                    {status.page?.name} <span className="font-normal text-muted-foreground">({status.page?.id})</span>
                  </dd>
                  <dt className="text-muted-foreground">Token</dt>
                  <dd className={tokenGood ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive'}>
                    {tokenText(status)}
                  </dd>
                  <dt className="text-muted-foreground">App</dt>
                  <dd>
                    {status.appId ?? '—'} {status.appSecretHint ? `· secret ${status.appSecretHint}` : ''}
                  </dd>
                  {status.connectedAt && (
                    <>
                      <dt className="text-muted-foreground">Connected</dt>
                      <dd>{new Date(status.connectedAt).toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })}</dd>
                    </>
                  )}
                </dl>
                <Button variant="outline" size="sm" disabled={busy !== null} onClick={() => setDisconnecting(true)}>
                  Disconnect
                </Button>
              </div>
            )}

            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault();
                void connect();
              }}
            >
              <p className="font-medium">{status?.connected ? 'Connect again or switch Page' : 'Connect the Page'}</p>
              <p className="text-xs text-muted-foreground">
                Make a user access token for your Meta app in the Graph API Explorer, with {NEEDED.join(', ')}. It is swapped for a
                long-lived Page token, which is saved; the user token itself is not kept.
              </p>
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label htmlFor={ids.app}>App ID</Label>
                  <Input id={ids.app} value={appId} onChange={(event) => setAppId(event.target.value)} autoComplete="off" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor={ids.secret}>App Secret</Label>
                  <Input
                    id={ids.secret}
                    type="password"
                    autoComplete="off"
                    placeholder={status?.appSecretHint ? `Saved (${status.appSecretHint}); leave empty to keep it` : ''}
                    value={appSecret}
                    onChange={(event) => setAppSecret(event.target.value)}
                  />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor={ids.token}>User access token</Label>
                <Input
                  id={ids.token}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  value={userToken}
                  onChange={(event) => setUserToken(event.target.value)}
                />
              </div>
              {choices && (
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-1">
                    <Label>Page</Label>
                    <Select value={pageId} onValueChange={setPageId}>
                      <SelectTrigger className="w-72">
                        <SelectValue placeholder="Pick a Page" />
                      </SelectTrigger>
                      <SelectContent>
                        {choices.map((choice) => (
                          <SelectItem key={choice.id} value={choice.id} disabled={!choice.canPost}>
                            {choice.name}
                            {choice.canPost ? '' : ' (your role cannot post)'}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <Button type="button" disabled={busy !== null || !pageId} onClick={() => void connect(pageId)}>
                    {busy === 'connect' && <Loader2 className="animate-spin" />}
                    Connect this Page
                  </Button>
                </div>
              )}
              {!choices && (
                <Button type="submit" disabled={busy !== null || userToken.trim().length < 20 || !appId.trim()}>
                  {busy === 'connect' && <Loader2 className="animate-spin" />}
                  Connect
                </Button>
              )}
            </form>

            <div className="space-y-1">
              <Label htmlFor={ids.version}>Graph API version</Label>
              <div className="flex flex-wrap gap-2">
                <Input
                  id={ids.version}
                  className="w-40"
                  placeholder={status?.graphVersion ?? 'v26.0'}
                  value={version}
                  onChange={(event) => setVersion(event.target.value)}
                />
                <Button
                  variant="outline"
                  disabled={busy !== null || !/^v\d{1,3}\.\d{1,2}$/.test(version.trim())}
                  onClick={() => void saveVersion(version.trim())}
                >
                  Save
                </Button>
                {status?.graphVersionSaved && (
                  <Button variant="ghost" disabled={busy !== null} onClick={() => void saveVersion(null)}>
                    Use the default
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">
                Now {status?.graphVersion ?? '—'}
                {status?.graphVersionSaved ? ' (saved here)' : ' (the default)'}. Change it when Meta retires this version.
              </p>
            </div>
          </>
        )}
      </div>

      <AlertDialog open={disconnecting} onOpenChange={setDisconnecting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect {status?.page?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              The saved Page token is deleted, so nothing can be published until the Page is connected again. Posts already on
              Facebook stay there.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex items-center gap-2 text-sm">
            <Checkbox id="forget-app" checked={forgetApp} onCheckedChange={(value) => setForgetApp(value === true)} />
            <Label htmlFor="forget-app">Also forget the App ID and App Secret</Label>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => void disconnect()}>Disconnect</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </SettingsSection>
  );
}
