/**
 * Blog and SEO settings: which photo libraries and trend sources to use, their keys, and the seed
 * searches. The admin saves them in Settings → Blog & SEO (public.ai_settings, service role only);
 * the command-line tools fall back to .env.local.
 *
 * Runtime-neutral (browser, Deno, Node): no npm, Deno or Node imports.
 */

export const STOCK_PROVIDERS = ["pexels", "unsplash", "pixabay", "openverse", "wikimedia"] as const;
export type StockProvider = (typeof STOCK_PROVIDERS)[number];
/** The catalogue (our own product photos) comes first, so our photos head each list. */
export const PHOTO_PROVIDERS = ["catalogue", ...STOCK_PROVIDERS] as const;
export type PhotoProvider = (typeof PHOTO_PROVIDERS)[number];

export const TREND_SOURCES = [
  "google_ads",
  "search_console",
  "google_trends",
  "google_suggest",
  "bing_suggest",
  "wikipedia",
  "youtube",
  "pinterest",
] as const;
export type TrendSourceName = (typeof TREND_SOURCES)[number];

/** The ai_settings row of each key, and the environment variable the command-line tools read. */
export const SEO_KEYS = {
  pexels: { setting: "pexels_api_key", env: "PEXELS_API_KEY", label: "Pexels API key" },
  unsplash: { setting: "unsplash_access_key", env: "UNSPLASH_ACCESS_KEY", label: "Unsplash access key" },
  pixabay: { setting: "pixabay_api_key", env: "PIXABAY_API_KEY", label: "Pixabay API key" },
  youtube: { setting: "youtube_api_key", env: "YOUTUBE_API_KEY", label: "YouTube Data API key" },
  pinterest: { setting: "pinterest_access_token", env: "PINTEREST_ACCESS_TOKEN", label: "Pinterest access token" },
  google: {
    setting: "google_service_account",
    env: "GOOGLE_SERVICE_ACCOUNT_JSON",
    label: "Google service account (JSON key)",
  },
  googleAdsToken: {
    setting: "google_ads_developer_token",
    env: "GOOGLE_ADS_DEVELOPER_TOKEN",
    label: "Google Ads developer token",
  },
} as const;
export type SeoKeyName = keyof typeof SEO_KEYS;
export const SEO_KEY_NAMES = Object.keys(SEO_KEYS) as SeoKeyName[];

/** The ai_settings row holding SeoConfig as JSON. */
export const SEO_CONFIG_SETTING = "seo_config";

export type SeoConfig = {
  /** Photo sources the generators search (stock ones also need their key, where they have one). */
  photoProviders: PhotoProvider[];
  /** Your Unsplash app's name, used in the credit links Unsplash requires (utm_source). */
  unsplashAppName: string;
  /** Google Ads account (digits only), and the manager account that reaches it, if any. */
  googleAdsCustomerId: string;
  googleAdsLoginCustomerId: string;
  /** Where search volumes are counted, e.g. "Tasmania" or "Australia". */
  googleAdsLocation: string;
  /** The site's domain in Search Console and Google Ads ideas. */
  siteDomain: string;
  trendSources: TrendSourceName[];
  /** Typed into Google's and Bing's search boxes next to our own keywords, to catch what is new. */
  trendSearches: string[];
  /** English Wikipedia pages whose views are followed (page titles, e.g. "Bánh_mì"). */
  wikipediaPages: string[];
  /** YouTube searches for new popular videos. */
  videoSearches: string[];
  /** Web searches the assistant may make in one step (1-10). */
  webSearchMaxUses: number;
};

export const DEFAULT_SEO_CONFIG: SeoConfig = {
  photoProviders: [...PHOTO_PROVIDERS],
  unsplashAppName: "saigon_express_blog",
  googleAdsCustomerId: "",
  googleAdsLoginCustomerId: "",
  googleAdsLocation: "Tasmania",
  siteDomain: "saigonexpress.com.au",
  trendSources: [...TREND_SOURCES],
  trendSearches: ["viral food", "food trends", "things to do hobart"],
  wikipediaPages: [
    "Bánh_mì",
    "Pho",
    "Laksa",
    "Gỏi_cuốn",
    "Spring_roll",
    "Bún_thịt_nướng",
    "Vietnamese_iced_coffee",
    "Vietnamese_cuisine",
    "Wonton",
    "Tom_yum",
    "Bubble_tea",
    "Lunar_New_Year",
  ],
  videoSearches: ["vietnamese food", "banh mi", "food trend australia"],
  webSearchMaxUses: 5,
};

const digits = (value: unknown) => String(value ?? "").replace(/[^\d]/g, "");

function stringList(value: unknown, fallback: string[], max = 40): string[] {
  if (!Array.isArray(value)) return [...fallback];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    const text = String(raw ?? "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    out.push(text);
    if (out.length >= max) break;
  }
  return out;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: readonly T[]): T[] {
  if (!Array.isArray(value)) return [...fallback];
  const wanted = new Set(value.map(String));
  return allowed.filter((item) => wanted.has(item));
}

/** A tolerant read of stored or submitted settings: unknown fields are dropped, missing ones defaulted. */
export function parseSeoConfig(value: unknown): SeoConfig {
  let raw: Record<string, unknown> = {};
  if (typeof value === "string" && value.trim()) {
    try {
      raw = JSON.parse(value);
    } catch {
      raw = {};
    }
  } else if (value && typeof value === "object") {
    raw = value as Record<string, unknown>;
  }
  const d = DEFAULT_SEO_CONFIG;
  const text = (v: unknown, fallback: string, max = 120) =>
    typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : fallback;
  const maxUses = Math.round(Number(raw.webSearchMaxUses));
  return {
    photoProviders: pick(raw.photoProviders, PHOTO_PROVIDERS, d.photoProviders),
    unsplashAppName: text(raw.unsplashAppName, d.unsplashAppName, 60).replace(/[^\w-]/g, "_") || d.unsplashAppName,
    googleAdsCustomerId: raw.googleAdsCustomerId === undefined ? d.googleAdsCustomerId : digits(raw.googleAdsCustomerId),
    googleAdsLoginCustomerId:
      raw.googleAdsLoginCustomerId === undefined ? d.googleAdsLoginCustomerId : digits(raw.googleAdsLoginCustomerId),
    googleAdsLocation: text(raw.googleAdsLocation, d.googleAdsLocation, 60) || d.googleAdsLocation,
    siteDomain:
      text(raw.siteDomain, d.siteDomain, 120)
        .replace(/^https?:\/\//, "")
        .replace(/\/.*$/, "")
        .replace(/^www\./, "") || d.siteDomain,
    trendSources: pick(raw.trendSources, TREND_SOURCES, d.trendSources),
    trendSearches: stringList(raw.trendSearches, d.trendSearches, 20),
    wikipediaPages: stringList(raw.wikipediaPages, d.wikipediaPages, 30).map((p) => p.replace(/ /g, "_")),
    videoSearches: stringList(raw.videoSearches, d.videoSearches, 10),
    webSearchMaxUses: Number.isFinite(maxUses) && maxUses >= 1 ? Math.min(maxUses, 10) : d.webSearchMaxUses,
  };
}

export type SeoKeys = Partial<Record<SeoKeyName, string>>;
export type SeoSetup = { config: SeoConfig; keys: SeoKeys };

/**
 * The settings in force: each key from its ai_settings row, else its environment variable; the
 * options from the seo_config row, with the old .env.local names (GOOGLE_ADS_CUSTOMER_ID,
 * UNSPLASH_APP_NAME, …) filling options that were never saved.
 */
export function seoSetupFrom(
  setting: (key: string) => string | null | undefined,
  env: (name: string) => string | null | undefined = () => undefined,
): SeoSetup {
  const stored = setting(SEO_CONFIG_SETTING);
  const config = parseSeoConfig(stored ?? "");
  if (!stored) {
    const customer = digits(env("GOOGLE_ADS_CUSTOMER_ID"));
    if (customer) config.googleAdsCustomerId = customer;
    const manager = digits(env("GOOGLE_ADS_LOGIN_CUSTOMER_ID"));
    if (manager) config.googleAdsLoginCustomerId = manager;
    const appName = env("UNSPLASH_APP_NAME")?.trim();
    if (appName) config.unsplashAppName = appName;
  }
  const keys: SeoKeys = {};
  for (const name of SEO_KEY_NAMES) {
    const value = setting(SEO_KEYS[name].setting)?.trim() || env(SEO_KEYS[name].env)?.trim();
    if (value) keys[name] = value;
  }
  return { config, keys };
}

/** Stock libraries that can run now: switched on and, where they need one, with a key. */
export function readyStockProviders(setup: SeoSetup): { ready: StockProvider[]; skipped: string[] } {
  const ready: StockProvider[] = [];
  const skipped: string[] = [];
  for (const provider of STOCK_PROVIDERS) {
    if (!setup.config.photoProviders.includes(provider)) continue;
    const keyName = provider === "pexels" || provider === "unsplash" || provider === "pixabay" ? provider : null;
    if (keyName && !setup.keys[keyName]) skipped.push(`${provider} (no key)`);
    else ready.push(provider);
  }
  return { ready, skipped };
}
