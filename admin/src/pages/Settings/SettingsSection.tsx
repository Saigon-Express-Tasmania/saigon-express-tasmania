import { ChevronDown, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { cn } from '@/lib/utils';
import { useSettingsSections } from './settingsSections';

/** Each section's colour: the icon tile, the tinted header and the outline. */
const TONES = {
  sky: {
    tile: 'bg-sky-500',
    header: 'bg-sky-50 hover:bg-sky-100 dark:bg-sky-950/50 dark:hover:bg-sky-950',
    border: 'border-sky-200 dark:border-sky-900',
  },
  emerald: {
    tile: 'bg-emerald-600',
    header: 'bg-emerald-50 hover:bg-emerald-100 dark:bg-emerald-950/50 dark:hover:bg-emerald-950',
    border: 'border-emerald-200 dark:border-emerald-900',
  },
  amber: {
    tile: 'bg-amber-500',
    header: 'bg-amber-50 hover:bg-amber-100 dark:bg-amber-950/50 dark:hover:bg-amber-950',
    border: 'border-amber-200 dark:border-amber-900',
  },
  red: {
    tile: 'bg-brand-red',
    header: 'bg-red-50 hover:bg-red-100 dark:bg-red-950/50 dark:hover:bg-red-950',
    border: 'border-red-200 dark:border-red-900',
  },
  violet: {
    tile: 'bg-violet-600',
    header: 'bg-violet-50 hover:bg-violet-100 dark:bg-violet-950/50 dark:hover:bg-violet-950',
    border: 'border-violet-200 dark:border-violet-900',
  },
  blue: {
    tile: 'bg-blue-600',
    header: 'bg-blue-50 hover:bg-blue-100 dark:bg-blue-950/50 dark:hover:bg-blue-950',
    border: 'border-blue-200 dark:border-blue-900',
  },
  indigo: {
    tile: 'bg-indigo-600',
    header: 'bg-indigo-50 hover:bg-indigo-100 dark:bg-indigo-950/50 dark:hover:bg-indigo-950',
    border: 'border-indigo-200 dark:border-indigo-900',
  },
  pink: {
    tile: 'bg-pink-600',
    header: 'bg-pink-50 hover:bg-pink-100 dark:bg-pink-950/50 dark:hover:bg-pink-950',
    border: 'border-pink-200 dark:border-pink-900',
  },
} as const;

const STATUS_STYLES = {
  ok: 'border-emerald-300 bg-emerald-100 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  info: 'border-sky-300 bg-sky-100 text-sky-800 dark:border-sky-800 dark:bg-sky-950 dark:text-sky-300',
  warn: 'border-amber-300 bg-amber-100 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300',
  error: 'border-red-300 bg-red-100 text-red-800 dark:border-red-800 dark:bg-red-950 dark:text-red-300',
  off: 'border-border bg-background text-muted-foreground',
} as const;

export type SectionStatus = { text: string; kind: keyof typeof STATUS_STYLES } | null | undefined | false;

export function StatusChip({ text, kind }: { text: string; kind: keyof typeof STATUS_STYLES }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 shrink-0 items-center rounded-full border px-2 text-xs font-medium whitespace-nowrap',
        STATUS_STYLES[kind],
      )}
    >
      {text}
    </span>
  );
}

type SettingsSectionProps = {
  /** Remembers whether the section is open. */
  id: string;
  title: string;
  /** One line, shown open or closed. */
  summary: string;
  icon: LucideIcon;
  tone: keyof typeof TONES;
  status?: SectionStatus | SectionStatus[];
  children: ReactNode;
};

/**
 * A coloured section that folds. Its content stays mounted while closed (only hidden), so unsaved
 * edits and the settings table are kept.
 */
export function SettingsSection({ id, title, summary, icon: Icon, tone, status, children }: SettingsSectionProps) {
  const { isOpen, toggle } = useSettingsSections();
  const contentId = useId();
  const headingId = useId();
  const open = isOpen(id);
  const colours = TONES[tone];
  const chips = (Array.isArray(status) ? status : [status]).filter((chip) => !!chip);

  return (
    <section
      aria-labelledby={headingId}
      className={cn('overflow-clip rounded-xl border bg-card text-card-foreground shadow-xs', colours.border)}
    >
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => toggle(id)}
          className={cn(
            'flex w-full cursor-pointer items-center gap-3 px-4 py-3 text-left transition-colors outline-none',
            'focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset',
            colours.header,
          )}
        >
          <span
            className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg text-white shadow-sm', colours.tile)}
          >
            <Icon className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span id={headingId} className="text-base font-semibold">
                {title}
              </span>
              {chips.map((chip) => (
                <StatusChip key={chip.text} {...chip} />
              ))}
            </span>
            <span className="block text-sm text-muted-foreground">{summary}</span>
          </span>
          <ChevronDown
            className={cn('size-5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', open && 'rotate-180')}
            aria-hidden
          />
        </button>
      </h3>
      <div id={contentId} hidden={!open} className={cn('border-t p-4 sm:p-5', colours.border)}>
        {children}
      </div>
    </section>
  );
}

/** A plain folding part inside a section. */
export function SettingsSubsection({
  id,
  title,
  note,
  children,
}: {
  id: string;
  title: string;
  note?: string;
  children: ReactNode;
}) {
  const { isOpen, toggle } = useSettingsSections();
  const contentId = useId();
  const open = isOpen(id);
  return (
    <section className="rounded-lg border">
      <h4>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={contentId}
          onClick={() => toggle(id)}
          className="flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2.5 text-left outline-none hover:bg-muted/60 focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          <ChevronDown
            className={cn('size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', !open && '-rotate-90')}
            aria-hidden
          />
          <span className="text-sm font-semibold">{title}</span>
          {note && <span className="ml-auto text-xs text-muted-foreground">{note}</span>}
        </button>
      </h4>
      <div id={contentId} hidden={!open} className="space-y-5 border-t p-3 sm:p-4">
        {children}
      </div>
    </section>
  );
}

/** A heading over the sections that belong together. */
export function SettingsGroup({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-3">
      <h2 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">{title}</h2>
      {children}
    </div>
  );
}
