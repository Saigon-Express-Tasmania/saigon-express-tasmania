import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Separator } from '@/components/ui/separator';
import supabase from '@/lib/supabase/client';
import { ExternalLink, Loader2, Star } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { countInvalidReviewLinks, isValidReviewUrl, type GoogleReviewLinks } from './googleReviewLinks';
import { SettingsSection, type SectionStatus } from './SettingsSection';

type GoogleReviewLinksCardProps = {
  value: GoogleReviewLinks;
  onChange: (next: GoogleReviewLinks) => void;
  disabled?: boolean;
  unsaved?: boolean;
};

type StoreOption = {
  id: string;
  name: string;
  isActive: boolean;
  /** A link saved for a store id that no longer exists. */
  missing?: boolean;
};

type StoreLocationRow = {
  id: number;
  name: string;
  is_active: boolean;
};

type ReviewLinkFieldProps = {
  id: string;
  label: string;
  value: string;
  placeholder: string;
  disabled: boolean;
  badge?: string;
  onChange: (value: string) => void;
};

function ReviewLinkField({
  id,
  label,
  value,
  placeholder,
  disabled,
  badge,
  onChange,
}: ReviewLinkFieldProps) {
  const trimmed = value.trim();
  const invalid = !isValidReviewUrl(value);

  return (
    <div className="grid gap-1.5">
      <div className="flex items-center gap-2">
        <Label htmlFor={id} className="text-xs font-medium">
          {label}
        </Label>
        {badge ? (
          <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
            {badge}
          </Badge>
        ) : null}
      </div>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="url"
          inputMode="url"
          value={value}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={(event) => onChange(event.target.value)}
          className="h-8 px-2 text-xs"
        />
        {trimmed && !invalid ? (
          <a
            href={trimmed}
            target="_blank"
            rel="noreferrer"
            className="text-muted-foreground hover:text-foreground"
            aria-label={`Open ${label} review link`}
            title="Open link"
          >
            <ExternalLink className="h-4 w-4" />
          </a>
        ) : null}
      </div>
      {invalid ? (
        <p className="text-xs text-destructive">Enter a full link starting with https://</p>
      ) : null}
    </div>
  );
}

export function GoogleReviewLinksCard({
  value,
  onChange,
  disabled = false,
  unsaved = false,
}: GoogleReviewLinksCardProps) {
  const [storeRows, setStoreRows] = useState<StoreLocationRow[]>([]);
  const [storesLoading, setStoresLoading] = useState(true);
  const [storesError, setStoresError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;

    async function loadStores() {
      setStoresLoading(true);
      setStoresError(null);
      const { data, error } = await supabase
        .from('store_locations')
        .select('id, name, is_active')
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });

      if (cancelled) return;
      if (error) {
        setStoreRows([]);
        setStoresError(error.message || 'Failed to load restaurants.');
      } else {
        setStoreRows((data ?? []) as StoreLocationRow[]);
      }
      setStoresLoading(false);
    }

    void loadStores();
    return () => {
      cancelled = true;
    };
  }, []);

  // Active restaurants, plus any restaurant (or deleted store id) that already has a
  // link, so a saved link can always be seen and cleared.
  const stores = useMemo<StoreOption[]>(() => {
    const options: StoreOption[] = storeRows
      .filter((row) => row.is_active || value.stores[String(row.id)]?.trim())
      .map((row) => ({ id: String(row.id), name: row.name, isActive: row.is_active }));

    if (!storesLoading && !storesError) {
      const known = new Set(storeRows.map((row) => String(row.id)));
      for (const storeId of Object.keys(value.stores)) {
        if (!known.has(storeId)) {
          options.push({ id: storeId, name: `Store #${storeId}`, isActive: false, missing: true });
        }
      }
    }
    return options;
  }, [storeRows, storesError, storesLoading, value.stores]);

  const setStoreLink = (storeId: string, url: string) => {
    onChange({ ...value, stores: { ...value.stores, [storeId]: url } });
  };

  const status: SectionStatus = countInvalidReviewLinks(value)
    ? { text: 'A link is not valid', kind: 'error' }
    : value.default.trim()
      ? { text: 'Default link set', kind: 'ok' }
      : { text: 'No default link', kind: 'warn' };

  return (
    <SettingsSection
      id="reviews"
      title="Google reviews"
      summary="The review link in the thank-you email that customers get."
      icon={Star}
      tone="amber"
      status={[!disabled && status, unsaved && { text: 'Unsaved changes', kind: 'warn' }]}
    >
        <p className="mb-4 max-w-3xl text-sm text-muted-foreground">
          An order uses its restaurant&apos;s link, or the default link when the restaurant has none (or the order has
          no restaurant). Get a link from Google Business Profile → &ldquo;Ask for reviews&rdquo; (it looks like{' '}
          <code>https://g.page/r/…/review</code>).
        </p>
        <div className="max-w-xl">
          <ReviewLinkField
            id="google-review-link-default"
            label="Default link"
            value={value.default}
            placeholder="https://g.page/r/…/review"
            disabled={disabled}
            onChange={(url) => onChange({ ...value, default: url })}
          />
        </div>

        <Separator className="my-4" />

        <p className="mb-3 text-xs font-medium text-muted-foreground">Per restaurant</p>
        {storesLoading ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            Loading restaurants…
          </div>
        ) : storesError ? (
          <p className="text-xs text-destructive">{storesError}</p>
        ) : stores.length === 0 ? (
          <p className="text-xs text-muted-foreground">No restaurants found.</p>
        ) : (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {stores.map((store) => (
              <ReviewLinkField
                key={store.id}
                id={`google-review-link-store-${store.id}`}
                label={store.name}
                badge={store.missing ? 'Not found' : store.isActive ? undefined : 'Inactive'}
                value={value.stores[store.id] ?? ''}
                placeholder="Uses the default link"
                disabled={disabled}
                onChange={(url) => setStoreLink(store.id, url)}
              />
            ))}
          </div>
        )}
    </SettingsSection>
  );
}
