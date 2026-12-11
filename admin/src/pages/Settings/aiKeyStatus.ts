import type { ProviderStatus } from '@/lib/ai/api';

/** "Set …abcd · saved 3 Dec 2026", "Set on the server (environment)" or "Not set". Keys themselves never reach the browser. */
export function keyStatusText(status: ProviderStatus | undefined): string {
  if (!status?.set) return 'Not set';
  if (status.source === 'env') return `Set on the server (environment) ${status.hint ?? ''}`.trim();
  const saved = status.updatedAt
    ? ` · saved ${new Date(status.updatedAt).toLocaleDateString('en-AU', { day: 'numeric', month: 'short', year: 'numeric' })}`
    : '';
  return `Set ${status.hint ?? ''}${saved}`;
}
