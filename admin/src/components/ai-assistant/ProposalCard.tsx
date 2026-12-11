import { useState } from 'react';
import { AlertTriangle, Check, CircleSlash, Loader2, RotateCcw, Undo2, X } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { productPreviewUrl } from '@/lib/ai/product-images';
import type { ChangeRow, ChangeSet } from '@/lib/ai/types';
import { cn } from '@/lib/utils';
import { BlogPostRow } from './BlogPostRow';
import { STATE_LABELS, fieldLabel, formatValue, isLongText, rowChanges, setState, type SetState } from './format';

const HIDDEN_INSERT_KEYS = new Set([
  'id',
  'product_type',
  'image_urls',
  'category_id',
  'customization_id',
  'sort_order',
  'key',
  'slug',
  'is_available',
  'is_published',
  'normalized',
  'language',
  'status',
  'source',
]);

/** Never listed field by field: stored data, or summed up elsewhere. */
const HIDDEN_KEYS = new Set(['content', 'reference', '_photos', 'related_post_ids', 'normalized']);

const STATE_STYLES: Record<SetState, string> = {
  proposed: 'bg-amber-100 text-amber-900 dark:bg-amber-500/20 dark:text-amber-200',
  applied: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-500/20 dark:text-emerald-200',
  partial: 'bg-sky-100 text-sky-900 dark:bg-sky-500/20 dark:text-sky-200',
  rejected: 'bg-muted text-muted-foreground',
  reverted: 'bg-muted text-muted-foreground',
  failed: 'bg-destructive/10 text-destructive',
};

function RowStatus({ row }: { row: ChangeRow }) {
  switch (row.status) {
    case 'applied':
      return <Check className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" aria-label="Applied" />;
    case 'failed':
      return <X className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-label="Failed" />;
    case 'reverted':
      return <Undo2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-label="Undone" />;
    case 'rejected':
      return <CircleSlash className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-label="Rejected" />;
    default:
      return null;
  }
}

function RowChanges({ row }: { row: ChangeRow }) {
  const changes = rowChanges(row).filter(
    (change) => !HIDDEN_KEYS.has(change.key) && (row.kind !== 'insert' || !HIDDEN_INSERT_KEYS.has(change.key)),
  );
  return (
    <div className="space-y-1">
      {changes.map((change) =>
        isLongText(change.key) || row.kind === 'insert' ? (
          <div key={change.key}>
            <span className="text-muted-foreground">{fieldLabel(change.key)}: </span>
            {row.kind !== 'insert' && (
              <p className="text-muted-foreground line-through decoration-muted-foreground/50">
                {formatValue(change.key, change.before)}
              </p>
            )}
            <span className={cn(row.kind !== 'insert' && 'block')}>{formatValue(change.key, change.after)}</span>
          </div>
        ) : (
          <div key={change.key} className="flex flex-wrap items-baseline gap-x-1">
            <span className="text-muted-foreground">{fieldLabel(change.key)}:</span>
            <span className="text-muted-foreground line-through decoration-muted-foreground/50">
              {formatValue(change.key, change.before)}
            </span>
            <span aria-hidden>→</span>
            <span className="font-medium">{formatValue(change.key, change.after)}</span>
            {change.delta && (
              <span
                className={cn(
                  'tabular-nums',
                  change.delta.startsWith('+') ? 'text-emerald-700' : change.delta.startsWith('-') ? 'text-rose-700' : '',
                )}
              >
                {change.delta}
              </span>
            )}
          </div>
        ),
      )}
    </div>
  );
}

function ImageRow({ row }: { row: ChangeRow }) {
  const current = productPreviewUrl(row.before?.image_urls, (row.before?.image_url as string | null) ?? null);
  return (
    <div className="grid grid-cols-2 gap-2">
      <figure className="space-y-1">
        {current ? (
          <img src={current} alt="Current" className="aspect-square w-full rounded-md border object-cover" />
        ) : (
          <div className="flex aspect-square w-full items-center justify-center rounded-md border text-xs text-muted-foreground">
            No photo
          </div>
        )}
        <figcaption className="text-center text-xs text-muted-foreground">Current</figcaption>
      </figure>
      <figure className="space-y-1">
        <a href={row.image?.draftUrl} target="_blank" rel="noreferrer">
          <img src={row.image?.draftUrl} alt="Drawn by AI" className="aspect-square w-full rounded-md border object-cover" />
        </a>
        <figcaption className="text-center text-xs text-muted-foreground">New ({row.image?.model})</figcaption>
      </figure>
    </div>
  );
}

const FB_HIDDEN_KEYS = new Set(['generated', 'images', 'caption', 'name', 'origin', 'conversation_id', 'schedule_at', 'post_type', 'status']);

/** A Facebook post: its images at their real shape, the text, and how it came about. */
function FacebookPostRow({ row }: { row: ChangeRow }) {
  const after = row.after;
  const images = Array.isArray(after.images)
    ? (after.images as Array<{ url: string; width?: number; height?: number; made_by_ai?: boolean }>)
    : null;
  const generated = (after.generated ?? null) as Record<string, unknown> | null;
  const caption = typeof after.caption === 'string' ? after.caption : null;
  const oldCaption = row.kind === 'update' && typeof row.before?.caption === 'string' ? row.before.caption : null;
  const others = rowChanges(row).filter((change) => !FB_HIDDEN_KEYS.has(change.key) || (change.key === 'status' && row.kind === 'update'));
  const suggested = typeof generated?.suggested_time === 'string' ? new Date(generated.suggested_time) : null;
  return (
    <div className="space-y-2">
      {images && images.length > 0 && (
        <div className={cn('grid gap-1.5', images.length > 1 ? 'grid-cols-2' : 'grid-cols-1')}>
          {images.map((image) => (
            <a key={image.url} href={image.url} target="_blank" rel="noreferrer" className="block">
              <img
                src={image.url}
                alt={image.made_by_ai ? 'Drawn by AI' : 'Menu photo'}
                className="w-full rounded-md border object-cover"
                style={{ aspectRatio: image.width && image.height ? `${image.width} / ${image.height}` : '1 / 1' }}
              />
            </a>
          ))}
        </div>
      )}
      {caption != null && (
        <div>
          {oldCaption != null && oldCaption !== caption && (
            <p className="whitespace-pre-wrap text-muted-foreground line-through decoration-muted-foreground/50">{oldCaption}</p>
          )}
          <p className="whitespace-pre-wrap">{caption}</p>
        </div>
      )}
      {row.kind === 'insert' && generated && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5 text-muted-foreground">
          {typeof generated.goal === 'string' && (
            <>
              <dt>Goal</dt>
              <dd className="text-foreground">{generated.goal}</dd>
            </>
          )}
          {typeof generated.link === 'string' && generated.link && (
            <>
              <dt>Link</dt>
              <dd className="break-all text-foreground">{generated.link}</dd>
            </>
          )}
          {suggested && (
            <>
              <dt>Best time</dt>
              <dd className="text-foreground">
                {suggested.toLocaleString('en-AU', { timeZone: 'Australia/Hobart', dateStyle: 'medium', timeStyle: 'short' })}
              </dd>
            </>
          )}
          {typeof generated.why === 'string' && generated.why && (
            <>
              <dt>Why</dt>
              <dd className="text-foreground">{generated.why}</dd>
            </>
          )}
        </dl>
      )}
      {others.map((change) => (
        <div key={change.key} className="flex flex-wrap items-baseline gap-x-1">
          <span className="text-muted-foreground">{fieldLabel(change.key)}:</span>
          {row.kind !== 'insert' && (
            <>
              <span className="text-muted-foreground line-through decoration-muted-foreground/50">
                {formatValue(change.key, change.before)}
              </span>
              <span aria-hidden>→</span>
            </>
          )}
          <span className="font-medium break-all">{formatValue(change.key, change.after)}</span>
        </div>
      ))}
      <p className="text-muted-foreground">
        {row.kind === 'insert' ? 'Saved as a draft on the Facebook posts page. A person publishes it there.' : null}
      </p>
    </div>
  );
}

export type ProposalCardProps = {
  set: ChangeSet;
  busy?: boolean;
  onApply?: (rowKeys?: string[]) => void;
  onReject?: () => void;
  onUndo?: () => void;
};

/** A proposal from the assistant: before → after per record, with Apply, Reject and Undo. */
export function ProposalCard({ set, busy = false, onApply, onReject, onUndo }: ProposalCardProps) {
  const state = setState(set);
  const proposedKeys = set.rows.filter((row) => row.status === 'proposed').map((row) => row.key);
  const [unselected, setUnselected] = useState<Set<string>>(() => new Set());
  const selected = proposedKeys.filter((key) => !unselected.has(key));
  const hasApplied = set.rows.some((row) => row.status === 'applied');
  const isImage = set.rows.length === 1 && set.rows[0].kind === 'image';
  const isPost = set.rows.length === 1 && set.rows[0].table === 'fb_posts';
  const canSelect = proposedKeys.length > 1 && !!onApply;

  const toggle = (key: string, on: boolean) =>
    setUnselected((prev) => {
      const next = new Set(prev);
      if (on) next.delete(key);
      else next.add(key);
      return next;
    });

  return (
    <div className="overflow-hidden rounded-lg border bg-card text-card-foreground shadow-xs">
      <div className="flex items-start gap-2 border-b px-3 py-2">
        <Badge variant="outline" className="mt-0.5 shrink-0 font-mono">
          P{set.number}
        </Badge>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium leading-snug">{set.summary}</p>
          <p className="text-xs text-muted-foreground">
            {set.rows.length} {set.rows.length === 1 ? 'change' : 'changes'}
            {set.manualOnly && state === 'proposed' ? ' · needs your OK (never auto-applied)' : ''}
          </p>
        </div>
        <span className={cn('shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', STATE_STYLES[state])}>
          {STATE_LABELS[state]}
        </span>
      </div>

      <div className={cn('divide-y px-3', !isImage && !isPost && 'max-h-96 overflow-y-auto')}>
        {set.rows.map((row) => (
          <div key={row.key} className="flex gap-2 py-2 text-xs">
            {row.status === 'proposed' && canSelect ? (
              <Checkbox
                className="mt-0.5"
                checked={!unselected.has(row.key)}
                onCheckedChange={(checked) => toggle(row.key, checked === true)}
                aria-label={`Include ${row.label}`}
              />
            ) : (
              <RowStatus row={row} />
            )}
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-medium">
                {row.label}
                {(row.kind === 'insert' || (row.kind === 'post' && !row.before)) && (
                  <Badge variant="secondary" className="ml-1.5 align-middle">
                    new
                  </Badge>
                )}
              </p>
              {row.kind === 'image' ? (
                <ImageRow row={row} />
              ) : row.table === 'fb_posts' ? (
                <FacebookPostRow row={row} />
              ) : row.kind === 'post' ? (
                <BlogPostRow row={row} />
              ) : (
                <RowChanges row={row} />
              )}
              {row.warnings.map((warning) => (
                <p key={warning} className="flex gap-1 text-amber-700 dark:text-amber-300">
                  <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
                  <span>{warning}</span>
                </p>
              ))}
              {row.error && <p className="text-destructive">{row.error}</p>}
            </div>
          </div>
        ))}
      </div>

      {(proposedKeys.length > 0 && (onApply || onReject)) || (hasApplied && onUndo) ? (
        <div className="flex items-center justify-end gap-2 border-t bg-muted/30 px-3 py-2">
          {busy && <Loader2 className="mr-auto h-4 w-4 animate-spin text-muted-foreground" />}
          {proposedKeys.length > 0 && onReject && (
            <Button variant="ghost" size="sm" disabled={busy} onClick={onReject}>
              Reject
            </Button>
          )}
          {proposedKeys.length > 0 && onApply && (
            <Button
              size="sm"
              disabled={busy || selected.length === 0}
              onClick={() => onApply(selected.length === proposedKeys.length ? undefined : selected)}
            >
              {isImage
                ? 'Use this photo'
                : isPost && set.rows[0].kind === 'insert'
                  ? 'Save draft'
                  : selected.length === proposedKeys.length
                  ? `Apply ${proposedKeys.length === 1 ? '' : `all ${proposedKeys.length}`}`.trim()
                  : `Apply ${selected.length} of ${proposedKeys.length}`}
            </Button>
          )}
          {hasApplied && onUndo && proposedKeys.length === 0 && (
            <Button variant="outline" size="sm" disabled={busy} onClick={onUndo}>
              <RotateCcw />
              Undo
            </Button>
          )}
        </div>
      ) : null}
    </div>
  );
}
