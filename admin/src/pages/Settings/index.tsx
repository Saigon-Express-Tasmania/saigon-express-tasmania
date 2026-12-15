import { DashboardLayout } from '@/components/layout';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { DEFAULT_HANDSON_TABLE_OPTIONS, ENV } from '@/constants';
import { usePageState } from '@/hooks/usePageState';
import {
  mergeColumnWidths,
  textColumnsFromWidths,
} from '@/lib/handsontableColumnWidths';
import Handsontable from 'handsontable';
import {
  AlertCircle,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  Loader2,
  Plus,
  RefreshCcw,
  Save,
  SlidersHorizontal,
  Undo2,
  Wrench,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { fetchSettings, saveSettings } from '@/lib/settings';
import { SelfDeliveryFeeCard } from './SelfDeliveryFeeCard';
import { AiSettingsCard } from './AiSettingsCard';
import { AutomationCard } from './AutomationCard';
import { BlogSeoSettingsCard } from './BlogSeoSettingsCard';
import { FacebookPageCard } from './FacebookPageCard';
import { FacebookPostsCard } from './FacebookPostsCard';
import { GoogleReviewLinksCard } from './GoogleReviewLinksCard';
import {
  countInvalidReviewLinks,
  EMPTY_GOOGLE_REVIEW_LINKS,
  GOOGLE_REVIEW_LINKS_KEY,
  parseGoogleReviewLinks,
  serializeGoogleReviewLinks,
  type GoogleReviewLinks,
} from './googleReviewLinks';
import {
  DEFAULT_SELF_DELIVERY_FEE,
  parseSelfDeliveryFee,
  SELF_DELIVERY_FEE_KEY,
  serializeSelfDeliveryFee,
  type SelfDeliveryFee,
} from './selfDeliveryFee';
import { SettingsGroup, SettingsSection } from './SettingsSection';
import { SettingsSectionsContext, useSettingsSectionsState } from './settingsSections';
import { revalidateFrontendCache } from './tools';
import type { SettingRow, SettingsTableUiState } from './types';

const SETTINGS_DEFAULT_COLUMN_WIDTHS: readonly number[] = [280, 620];
const SETTINGS_COL_HEADERS = ['Key', 'Value'];

function rowToSetting(row: unknown[]): SettingRow {
  return {
    key: String(row[0] ?? ''),
    value: String(row[1] ?? ''),
  };
}

function settingToRow(setting: SettingRow): string[] {
  return [setting.key, setting.value];
}

function getSettingValue(
  rows: SettingRow[],
  ...candidateKeys: string[]
): string | undefined {
  const keySet = new Set(candidateKeys.map((key) => key.toLowerCase()));
  const row = rows.find((item) => keySet.has(item.key.trim().toLowerCase()));
  const value = row?.value?.trim();
  return value ? value : undefined;
}

function isSettingKey(key: string, settingKey: string): boolean {
  return key.trim().toLowerCase() === settingKey;
}

/** Keys edited in their own sections below the grid, not in the grid itself. */
function isCardSettingKey(key: string): boolean {
  return (
    isSettingKey(key, SELF_DELIVERY_FEE_KEY) || isSettingKey(key, GOOGLE_REVIEW_LINKS_KEY)
  );
}

type CardSettings = {
  selfDeliveryFee: SelfDeliveryFee;
  googleReviewLinks: GoogleReviewLinks;
};

function splitCardSettings(rows: SettingRow[]): CardSettings & { tableRows: SettingRow[] } {
  const feeRow = rows.find((row) => isSettingKey(row.key, SELF_DELIVERY_FEE_KEY));
  const reviewLinksRow = rows.find((row) => isSettingKey(row.key, GOOGLE_REVIEW_LINKS_KEY));
  return {
    tableRows: rows.filter((row) => !isCardSettingKey(row.key)),
    selfDeliveryFee: parseSelfDeliveryFee(feeRow?.value),
    googleReviewLinks: parseGoogleReviewLinks(reviewLinksRow?.value),
  };
}

/**
 * saveSettings() deletes every key missing from the rows, so the card settings must
 * be merged back in. Review links with no link at all are left out (deleted).
 */
function mergeCardSettings(tableRows: SettingRow[], cards: CardSettings): SettingRow[] {
  const rows: SettingRow[] = [
    ...tableRows.filter((row) => !isCardSettingKey(row.key)),
    {
      key: SELF_DELIVERY_FEE_KEY,
      value: serializeSelfDeliveryFee(cards.selfDeliveryFee),
    },
  ];
  const reviewLinks = serializeGoogleReviewLinks(cards.googleReviewLinks);
  if (reviewLinks) {
    rows.push({ key: GOOGLE_REVIEW_LINKS_KEY, value: reviewLinks });
  }
  return rows;
}

/** The three sections the Save button covers, as they would be saved: a difference is an unsaved edit. */
function shopFingerprint(tableRows: SettingRow[], cards: CardSettings) {
  return {
    general: JSON.stringify(
      tableRows
        .map((row) => [row.key.trim(), row.value])
        .filter(([key]) => key)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
    delivery: serializeSelfDeliveryFee(cards.selfDeliveryFee),
    reviews: serializeGoogleReviewLinks(cards.googleReviewLinks) ?? '',
  };
}

type ShopFingerprint = ReturnType<typeof shopFingerprint>;

const UNSAVED = { text: 'Unsaved changes', kind: 'warn' } as const;

export function Settings() {
  const hotTableRef = useRef<HTMLDivElement | null>(null);
  const hotInstanceRef = useRef<Handsontable | null>(null);

  const [settings, setSettings] = useState<SettingRow[]>([]);
  const [selfDeliveryFee, setSelfDeliveryFee] = useState<SelfDeliveryFee>(
    DEFAULT_SELF_DELIVERY_FEE,
  );
  const [googleReviewLinks, setGoogleReviewLinks] = useState<GoogleReviewLinks>(
    EMPTY_GOOGLE_REVIEW_LINKS,
  );
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isRunningTool, setIsRunningTool] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tableUpdateTimestamp, setTableUpdateTimestamp] = useState(0);
  // Null until the settings have loaded. Saving deletes the keys it can't see, so it has to wait for them.
  const [saved, setSaved] = useState<ShopFingerprint | null>(null);
  const sections = useSettingsSectionsState();
  const generalOpen = sections.isOpen('general');

  const [tableUi, setTableUi] = usePageState<SettingsTableUiState>(
    'settingsTable',
    {},
  );

  const getSettingsFromTable = (): SettingRow[] => {
    if (!hotInstanceRef.current) return settings;
    const data = hotInstanceRef.current.getData?.();
    if (!data) return settings;
    return data.map((row: unknown[]) => rowToSetting(row));
  };

  const refreshSettings = async () => {
    setIsLoading(true);
    setError(null);

    try {
      const loadedSettings = await fetchSettings();
      const loaded = splitCardSettings(loadedSettings);
      setTableUpdateTimestamp(Date.now());
      setSettings(loaded.tableRows);
      setSelfDeliveryFee(loaded.selfDeliveryFee);
      setGoogleReviewLinks(loaded.googleReviewLinks);
      setSaved(shopFingerprint(loaded.tableRows, loaded));
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to load settings.';
      setError(message);
      setTableUpdateTimestamp(Date.now());
      setSettings([]);
      setSelfDeliveryFee(DEFAULT_SELF_DELIVERY_FEE);
      setGoogleReviewLinks(EMPTY_GOOGLE_REVIEW_LINKS);
      setSaved(null);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void refreshSettings();
  }, []);

  useEffect(() => {
    if (!hotTableRef.current) return;

    const colWidths = mergeColumnWidths(
      SETTINGS_DEFAULT_COLUMN_WIDTHS,
      tableUi.columnWidths,
    );

    const instance = new Handsontable(hotTableRef.current, {
      ...DEFAULT_HANDSON_TABLE_OPTIONS,
      stretchH: 'none',
      width: '100%',
      height: 'auto',
      data: [],
      colHeaders: SETTINGS_COL_HEADERS,
      columns: textColumnsFromWidths(colWidths),
      afterColumnResize: (newSize, column) => {
        setTableUi((prev) => {
          const merged = mergeColumnWidths(
            SETTINGS_DEFAULT_COLUMN_WIDTHS,
            prev.columnWidths,
          );
          merged[column] = newSize;
          return { ...prev, columnWidths: merged };
        });
      },
      afterChange: () => {
        if (!hotInstanceRef.current) return;
        const data = hotInstanceRef.current.getData?.();
        if (!data) return;
        setSettings(data.map((row: unknown[]) => rowToSetting(row)));
      },
      afterRemoveRow: () => {
        if (!hotInstanceRef.current) return;
        const data = hotInstanceRef.current.getData?.();
        if (!data) return;
        setSettings(data.map((row: unknown[]) => rowToSetting(row)));
      },
    });

    hotInstanceRef.current = instance;

    return () => {
      if (hotInstanceRef.current) {
        hotInstanceRef.current.destroy();
        hotInstanceRef.current = null;
      }
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- mount-only Handsontable init

  useEffect(() => {
    if (!hotInstanceRef.current) return;
    hotInstanceRef.current.loadData(settings.map((setting) => settingToRow(setting)));
  }, [tableUpdateTimestamp]);

  // The table can't measure itself while its section is closed or the settings are loading.
  useEffect(() => {
    if (!generalOpen || isLoading) return;
    hotInstanceRef.current?.refreshDimensions();
    hotInstanceRef.current?.render();
  }, [generalOpen, isLoading]);

  const unsaved = useMemo(() => {
    if (!saved) return null;
    const now = shopFingerprint(settings, { selfDeliveryFee, googleReviewLinks });
    return {
      general: now.general !== saved.general,
      delivery: now.delivery !== saved.delivery,
      reviews: now.reviews !== saved.reviews,
    };
  }, [saved, settings, selfDeliveryFee, googleReviewLinks]);
  const unsavedNames = unsaved
    ? [unsaved.general && 'General', unsaved.delivery && 'Delivery fee', unsaved.reviews && 'Google reviews'].filter(
        (name): name is string => !!name,
      )
    : [];

  const handleSaveSettings = async () => {
    const invalidReviewLinks = countInvalidReviewLinks(googleReviewLinks);
    if (invalidReviewLinks > 0) {
      toast.error(
        `Fix the ${invalidReviewLinks === 1 ? 'Google review link' : `${invalidReviewLinks} Google review links`} marked in red before saving.`,
      );
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const savedSettings = mergeCardSettings(getSettingsFromTable(), {
        selfDeliveryFee,
        googleReviewLinks,
      });
      await saveSettings(savedSettings);
      const saved = splitCardSettings(savedSettings);
      setSettings(saved.tableRows);
      setSelfDeliveryFee(saved.selfDeliveryFee);
      setGoogleReviewLinks(saved.googleReviewLinks);
      setSaved(shopFingerprint(saved.tableRows, saved));
      toast.success('Settings saved.');
    } catch (err) {
      const message =
        err instanceof Error ? err.message : 'Failed to save settings.';
      setError(message);
      toast.error(message);
    } finally {
      setIsSaving(false);
    }
  };

  const handleAddRow = () => {
    setTableUpdateTimestamp(Date.now());
    setSettings((prev) => [...prev, { key: '', value: '' }]);
  };

  const handleRevalidateFrontend = async () => {
    setIsRunningTool(true);
    try {
      const tableSettings = getSettingsFromTable();
      const frontendUrl = getSettingValue(tableSettings, 'site_url');

      await revalidateFrontendCache({
        frontendUrl: frontendUrl ?? '',
        revalidateToken: ENV.cacheRevalidateSecret ?? '',
      });
      toast.success('Frontend cache revalidated.');
    } catch (err) {
      const message =
        err instanceof Error
          ? err.message
          : 'Failed to revalidate frontend cache.';
      toast.error(message);
    } finally {
      setIsRunningTool(false);
    }
  };

  const formDisabled = isLoading || isSaving || !saved;

  return (
    <DashboardLayout title="Settings">
      <SettingsSectionsContext.Provider value={sections}>
        <div className="mx-auto max-w-6xl space-y-6 pb-40">
          {/* Stays at the top while the page scrolls; -top-6 undoes the padding of the scrolling area. */}
          <div className="sticky -top-6 z-30 -mx-6 -mt-6 flex flex-wrap items-center gap-2 border-b bg-background/95 px-6 py-3 backdrop-blur-sm">
            <Button variant="ghost" size="sm" onClick={sections.expandAll}>
              <ChevronsUpDown />
              Expand all
            </Button>
            <Button variant="ghost" size="sm" onClick={sections.collapseAll}>
              <ChevronsDownUp />
              Collapse all
            </Button>

            <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
              <p role="status" className="text-sm font-medium text-amber-700 dark:text-amber-400">
                {unsavedNames.length > 0 && `Unsaved changes: ${unsavedNames.join(', ')}`}
              </p>
              {unsavedNames.length > 0 && (
                <Button variant="ghost" size="sm" disabled={formDisabled} onClick={() => void refreshSettings()}>
                  <Undo2 />
                  Undo
                </Button>
              )}
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="sm" disabled={isRunningTool}>
                    {isRunningTool ? <Loader2 className="animate-spin" /> : <Wrench />}
                    Tools
                    <ChevronDown />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  <DropdownMenuItem onClick={() => void handleRevalidateFrontend()} disabled={isRunningTool}>
                    <RefreshCcw className="mr-2 h-4 w-4" />
                    Revalidate Frontend Cache
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
              {/* Not disabled when nothing looks changed: a cell still being typed in is saved by this click. */}
              <Button
                size="sm"
                disabled={formDisabled}
                onClick={() => void handleSaveSettings()}
                title="Saves General, Delivery fee and Google reviews. The other sections have their own buttons."
              >
                {isSaving ? <Loader2 className="animate-spin" /> : <Save />}
                Save shop settings
              </Button>
            </div>
          </div>

          {error && (
            <div className="flex items-start gap-3 rounded-md bg-destructive/10 p-4">
              <AlertCircle className="mt-0.5 h-5 w-5 flex-shrink-0 text-destructive" />
              <div className="flex-1">
                <h3 className="font-semibold text-destructive">Error</h3>
                <p className="text-sm text-destructive/80">{error}</p>
              </div>
              {!saved && (
                <Button variant="outline" size="sm" disabled={isLoading} onClick={() => void refreshSettings()}>
                  Try again
                </Button>
              )}
            </div>
          )}

          <SettingsGroup title="Shop">
            <SettingsSection
              id="general"
              title="General"
              summary="Website settings, stored as keys and values. Visitors can read these, so never put a key or password here."
              icon={SlidersHorizontal}
              tone="sky"
              status={[
                !isLoading && settings.length > 0 && { text: `${settings.length} settings`, kind: 'off' },
                unsaved?.general && UNSAVED,
              ]}
            >
              {isLoading && (
                <div className="flex items-center justify-center py-8">
                  <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                </div>
              )}

              {!isLoading && saved && settings.length === 0 && (
                <div className="py-8 text-center">
                  <p className="mb-4 text-muted-foreground">No settings yet</p>
                  <Button onClick={handleAddRow} variant="outline">
                    <Plus />
                    Create First Setting
                  </Button>
                </div>
              )}

              <div className="isolate" style={{ display: isLoading || settings.length === 0 ? 'none' : 'block' }}>
                <div ref={hotTableRef} />
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <Button onClick={handleAddRow} disabled={formDisabled} variant="outline" size="sm">
                    <Plus />
                    Add row
                  </Button>
                  <p className="text-xs text-muted-foreground">Right-click a row to insert or delete rows.</p>
                </div>
              </div>
            </SettingsSection>

            <SelfDeliveryFeeCard
              value={selfDeliveryFee}
              onChange={setSelfDeliveryFee}
              disabled={formDisabled}
              unsaved={unsaved?.delivery}
            />

            <GoogleReviewLinksCard
              value={googleReviewLinks}
              onChange={setGoogleReviewLinks}
              disabled={formDisabled}
              unsaved={unsaved?.reviews}
            />
          </SettingsGroup>

          <SettingsGroup title="AI & content">
            <AutomationCard />
            <AiSettingsCard />
            <BlogSeoSettingsCard />
          </SettingsGroup>

          <SettingsGroup title="Facebook">
            <FacebookPageCard />
            <FacebookPostsCard />
          </SettingsGroup>
        </div>
      </SettingsSectionsContext.Provider>
    </DashboardLayout>
  );
}
