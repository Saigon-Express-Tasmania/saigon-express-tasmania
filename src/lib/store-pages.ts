import type { StoreLocation } from "@/types";

/**
 * Per-store landing pages (`/stores/<slug>`). Each store targets the search
 * keywords of its own suburb ("vietnamese restaurant north hobart", "takeaway
 * sorell", "halal food sandy bay" — see the `seo_keywords` table, group
 * `location`), which a single shared `/stores` page cannot rank for.
 *
 * Stores come from the `store_locations` table. The entries below add what the
 * table does not hold: a stable URL slug, the public name, nearby suburbs and
 * the key of the page copy in `messages/{locale}.json` → `StorePage.stores`.
 * A store without an entry still gets a page, with a slug made from its name
 * and the generic copy.
 */
export type StorePageKey =
  | "northHobart"
  | "loungeBar"
  | "hobartCbd"
  | "sandyBay"
  | "kingston"
  | "glebeHill"
  | "sorell"
  | "sorellGateway";

type StorePageConfig = {
  key: StorePageKey;
  slug: string;
  displayName: string;
  /** Suburbs within a short drive, most searched first. */
  nearbySuburbs: readonly string[];
  /** Wider area the store serves, for `areaServed` structured data. */
  area: string;
  halal?: boolean;
  bar?: boolean;
};

/** Keyed by the store name in the database without its "SGE " prefix, lowercased. */
const STORE_PAGE_CONFIG: Record<string, StorePageConfig> = {
  "north hobart": {
    key: "northHobart",
    slug: "north-hobart",
    displayName: "Saigon Express North Hobart",
    nearbySuburbs: ["New Town", "West Hobart", "Lenah Valley", "Moonah", "Mount Stuart"],
    area: "North Hobart",
  },
  "lounge & bar": {
    key: "loungeBar",
    slug: "saigon-lounge-bar-north-hobart",
    displayName: "Saigon Express Lounge & Bar",
    nearbySuburbs: ["New Town", "West Hobart", "Hobart CBD", "Lenah Valley"],
    area: "North Hobart",
    bar: true,
  },
  cbd: {
    key: "hobartCbd",
    slug: "hobart-cbd",
    displayName: "Saigon Express Hobart CBD",
    nearbySuburbs: ["Battery Point", "Salamanca", "West Hobart", "South Hobart", "Glebe"],
    area: "Hobart",
  },
  "sandy bay": {
    key: "sandyBay",
    slug: "sandy-bay",
    displayName: "Saigon Express Sandy Bay",
    nearbySuburbs: ["Dynnyrne", "Mount Nelson", "Taroona", "Battery Point"],
    area: "Sandy Bay",
    halal: true,
  },
  kingston: {
    key: "kingston",
    slug: "kingston",
    displayName: "Saigon Express Kingston",
    nearbySuburbs: [
      "Kingston Beach",
      "Blackmans Bay",
      "Huntingfield",
      "Margate",
      "Snug",
    ],
    area: "Kingborough",
  },
  "glebe hill": {
    key: "glebeHill",
    slug: "glebe-hill-howrah",
    displayName: "Saigon Express Glebe Hill",
    nearbySuburbs: [
      "Rokeby",
      "Tranmere",
      "Bellerive",
      "Rosny",
      "Lauderdale",
      "Mornington",
      "Clarendon Vale",
    ],
    area: "Hobart's Eastern Shore",
  },
  sorell: {
    key: "sorell",
    slug: "sorell",
    displayName: "Saigon Express Sorell",
    nearbySuburbs: [
      "Midway Point",
      "Penna",
      "Dodges Ferry",
      "Primrose Sands",
      "Richmond",
      "Dunalley",
    ],
    area: "Sorell",
  },
  gateway: {
    key: "sorellGateway",
    slug: "sorell-gateway",
    displayName: "Saigon Express Gateway Sorell",
    nearbySuburbs: ["Midway Point", "Forcett", "Lewisham", "Carlton", "Dodges Ferry"],
    area: "Sorell",
  },
};

const INTERNAL_NAME_PREFIX = /^SGE\s+/i;

function configFor(store: Pick<StoreLocation, "name">): StorePageConfig | null {
  const key = store.name.replace(INTERNAL_NAME_PREFIX, "").trim().toLowerCase();
  return STORE_PAGE_CONFIG[key] ?? null;
}

function slugify(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** Public store name: the database holds internal names such as "SGE CBD". */
export function storeDisplayName(store: Pick<StoreLocation, "name">): string {
  const config = configFor(store);
  if (config) return config.displayName;
  return INTERNAL_NAME_PREFIX.test(store.name)
    ? `Saigon Express ${store.name.replace(INTERNAL_NAME_PREFIX, "").trim()}`
    : store.name;
}

export function storeSlug(store: Pick<StoreLocation, "id" | "name">): string {
  return (
    configFor(store)?.slug ||
    slugify(store.name.replace(INTERNAL_NAME_PREFIX, "")) ||
    `store-${store.id}`
  );
}

/** Locale-less path of a store page. */
export function storePagePath(store: Pick<StoreLocation, "id" | "name">): string {
  return `/stores/${storeSlug(store)}`;
}

export type StorePageInfo = {
  slug: string;
  path: string;
  displayName: string;
  /** Key of the store's own copy under `StorePage.stores`; `null` → generic copy. */
  copyKey: StorePageKey | null;
  nearbySuburbs: readonly string[];
  area: string;
  halal: boolean;
  bar: boolean;
};

export function storePageInfo(store: StoreLocation): StorePageInfo {
  const config = configFor(store);
  return {
    slug: storeSlug(store),
    path: storePagePath(store),
    displayName: storeDisplayName(store),
    copyKey: config?.key ?? null,
    nearbySuburbs: config?.nearbySuburbs ?? [],
    area: config?.area ?? store.suburb ?? "Tasmania",
    halal: config?.halal ?? false,
    bar: config?.bar ?? false,
  };
}

export function findStoreBySlug(
  stores: StoreLocation[],
  slug: string,
): StoreLocation | null {
  const wanted = slug.trim().toLowerCase();
  return (
    stores.find((store) => store.isActive && storeSlug(store) === wanted) ?? null
  );
}

const DAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export type StoreDayKey = (typeof DAY_KEYS)[number];

export type StoreDayHours = {
  day: StoreDayKey;
  /** e.g. "11:00 AM – 8:30 PM"; `null` when the store is closed that day. */
  hours: string | null;
};

/** The store's opening hours for each day, Monday first. */
export function storeWeeklyHours(hoursJson: string | null): StoreDayHours[] {
  if (!hoursJson) return [];
  try {
    const parsed = JSON.parse(hoursJson) as Record<string, string | null>;
    const byDay = new Map(
      Object.entries(parsed).map(([day, value]) => [
        day.slice(0, 3).toLowerCase(),
        value,
      ]),
    );
    if (!DAY_KEYS.some((day) => byDay.get(day)?.trim())) return [];
    return DAY_KEYS.map((day) => ({
      day,
      hours: byDay.get(day)?.trim().replace(/\s*-\s*/, " – ") || null,
    }));
  } catch {
    return [];
  }
}

/** Google Maps directions link for a store. */
export function storeDirectionsUrl(store: StoreLocation): string {
  const destination = `${storeDisplayName(store)}, ${store.address}`;
  return `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}`;
}
