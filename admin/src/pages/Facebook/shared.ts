import { fromHobart, HOBART, hobartParts } from '@/lib/ai/scopes/facebook/checks';

export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** "11 Dec 2026, 6:30 pm", Hobart time. */
export function hobartText(value: string | Date | null | undefined): string {
  if (!value) return '—';
  const moment = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(moment.getTime())) return '—';
  return moment.toLocaleString('en-AU', { timeZone: HOBART, dateStyle: 'medium', timeStyle: 'short' });
}

/** The value of a datetime-local input showing this moment in Hobart. */
export function toHobartInput(value: string | Date | null | undefined): string {
  if (!value) return '';
  const moment = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(moment.getTime())) return '';
  const parts = hobartParts(moment);
  return `${parts.date}T${parts.time}`;
}

/** A datetime-local value read as Hobart time. */
export function fromHobartInput(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  if (!match) return null;
  const [, year, month, day, hour, minute] = match.map(Number);
  return fromHobart(year, month, day, hour, minute);
}

export const STATUS_LABELS: Record<string, string> = {
  draft: 'Draft',
  publishing: 'Publishing',
  scheduled: 'Scheduled',
  published: 'Published',
  rejected: 'Rejected',
  failed: 'Failed',
  unknown: 'Check the Page',
  deleted: 'Deleted',
};

export const STATUS_STYLES: Record<string, string> = {
  draft: 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200',
  publishing: 'bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200',
  scheduled: 'bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200',
  published: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200',
  rejected: 'bg-muted text-muted-foreground',
  failed: 'bg-destructive/10 text-destructive',
  unknown: 'bg-destructive/10 text-destructive',
  deleted: 'bg-muted text-muted-foreground',
};

export const POST_TYPE_LABELS: Record<string, string> = {
  text: 'Text',
  link: 'Link',
  photo: 'Photo',
  photos: 'Photos',
};
