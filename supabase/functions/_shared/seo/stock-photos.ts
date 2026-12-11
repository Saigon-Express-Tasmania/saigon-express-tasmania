/**
 * Photos for blog posts: our own product catalogue, plus the free stock libraries Pexels, Unsplash,
 * Pixabay, Openverse and Wikimedia Commons.
 *
 * Runtime-neutral (Deno in admin-seo, Node in the command-line generator): fetch only. Resizing and
 * uploading happen elsewhere (sharp in Node, a canvas in the admin).
 *
 * How each library's photos are used:
 *   - Pexels, Pixabay, Openverse and Wikimedia Commons: copied to our R2 CDN as WebP, so next/image
 *     serves them from an allowed host. Pixabay's terms forbid permanent hotlinking.
 *   - Unsplash: the API terms require linking to Unsplash's own image URLs (images.unsplash.com,
 *     allowed in next.config.ts) and reporting each use to the photo's download_location.
 *   - Pixabay asks for API responses to be cached for 24 hours (see the getJson option).
 *   - Openverse and Wikimedia Commons: only licences that allow commercial use and changes (CC0,
 *     public domain, CC BY, CC BY-SA); the credit names the author and licence, as CC BY requires.
 *
 * A chosen photo is always looked up again by its key (lookupPhoto) before it is downloaded, so a
 * download URL never comes from the model or the browser.
 */

import type { PhotoProvider, StockProvider } from "./config.ts";

// deno-lint-ignore no-explicit-any
type Raw = Record<string, any>;

const USER_AGENT = "saigon-express-blog-photos/1.0";
const MIN_WIDTH = 1200;
// Openverse reports the size of the copy it indexes, often 1024 px for Flickr; enough for the article hero.
export const MIN_PHOTO_WIDTH = 1000;
// Openverse licences that allow commercial use and resizing. Each needs a credit (cc0/pdm don't, we credit anyway).
const OPENVERSE_LICENCES = new Set(["cc0", "pdm", "by", "by-sa"]);
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_PHOTO_BYTES = 15 * 1024 * 1024;

export const PROVIDER_LABEL: Record<PhotoProvider, string> = {
  catalogue: "Saigon Express catalogue",
  pexels: "Pexels",
  unsplash: "Unsplash",
  pixabay: "Pixabay",
  openverse: "Openverse",
  wikimedia: "Wikimedia Commons",
};

export type CatalogueKind = "menu" | "catering" | "wholesale";

export type PhotoCandidate = {
  /** "<provider>:<id>", the handle the model and the proposals use. */
  key: string;
  provider: PhotoProvider;
  id: string;
  description: string;
  /** Shown in Creative Commons credits and for catalogue photos (the product's name). */
  title?: string;
  width: number;
  height: number;
  /** A small copy for looking at (about 400-640 px wide). */
  thumbUrl: string;
  /** The copy to download and store (not for Unsplash, which is hotlinked). */
  sourceUrl?: string;
  /** Unsplash only: the URL stored in the post, and the use to report. */
  hotlinkUrl?: string;
  downloadLocation?: string;
  pageUrl: string;
  /** The library's home page as the credit links it ("on Pexels"), with Unsplash's referral tags. */
  providerUrl?: string;
  creator: string;
  creatorUrl?: string;
  licence: string;
  licenceUrl?: string;
  /** Catalogue only: menu item, catering pack or wholesale product. */
  kind?: CatalogueKind;
};

export type PhotoKeys = { pexels?: string; unsplash?: string; pixabay?: string; unsplashAppName?: string };

export type GetJson = (url: string, headers: Record<string, string>, cacheKey?: string) => Promise<unknown>;

export type StockOptions = {
  keys: PhotoKeys;
  /**
   * JSON GET. `cacheKey` is set (without secrets) for responses that should be kept for a day; the
   * default keeps them in memory, the command line passes one with a disk cache.
   */
  getJson?: GetJson;
};

const memoryCache = new Map<string, { expires: number; data: unknown }>();

export async function fetchJson(url: string, headers: Record<string, string> = {}): Promise<unknown> {
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`${response.status} ${response.statusText} from ${new URL(url).host}: ${body.slice(0, 200)}`);
  }
  return response.json();
}

const defaultGetJson: GetJson = async (url, headers, cacheKey) => {
  if (!cacheKey) return fetchJson(url, headers);
  const hit = memoryCache.get(cacheKey);
  if (hit && hit.expires > Date.now()) return hit.data;
  const data = await fetchJson(url, headers);
  if (memoryCache.size > 300) memoryCache.clear();
  memoryCache.set(cacheKey, { expires: Date.now() + DAY_MS, data });
  return data;
};

function clean(text: unknown): string {
  return String(text ?? "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Plain text from the small HTML snippets Wikimedia puts in its metadata. */
function stripHtml(html: unknown): string {
  return clean(
    String(html ?? "")
      .replace(/<[^>]*>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/&quot;/g, '"')
      .replace(/&#0?39;/g, "'")
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&amp;/g, "&"),
  );
}

function unsplashLink(url: string, appName: string | undefined): string {
  const u = new URL(url);
  u.searchParams.set("utm_source", appName || "saigon_express_blog");
  u.searchParams.set("utm_medium", "referral");
  return u.toString();
}

const isLandscape = (width: number, height: number) => width >= height * 1.2;

// ---------------------------------------------------------------------------
// Pexels
// ---------------------------------------------------------------------------

function pexelsPhoto(p: Raw, query: string): PhotoCandidate {
  return {
    key: `pexels:${p.id}`,
    provider: "pexels",
    id: String(p.id),
    description: clean(p.alt) || query,
    width: p.width,
    height: p.height,
    thumbUrl: p.src?.medium ?? p.src?.large,
    sourceUrl: `${p.src.original}?auto=compress&cs=tinysrgb&w=2000`,
    pageUrl: p.url,
    providerUrl: "https://www.pexels.com/",
    creator: clean(p.photographer) || "Unknown photographer",
    creatorUrl: p.photographer_url,
    licence: "Pexels License",
    licenceUrl: "https://www.pexels.com/license/",
  };
}

async function searchPexels(query: string, perPage: number, options: StockOptions) {
  const url = new URL("https://api.pexels.com/v1/search");
  url.searchParams.set("query", query);
  url.searchParams.set("orientation", "landscape");
  url.searchParams.set("per_page", String(perPage));
  const data = (await getter(options)(url.toString(), { Authorization: options.keys.pexels ?? "" })) as Raw;
  return ((data.photos ?? []) as Raw[]).filter((p) => p.width >= MIN_WIDTH).map((p) => pexelsPhoto(p, query));
}

async function lookupPexels(id: string, options: StockOptions) {
  const data = (await getter(options)(`https://api.pexels.com/v1/photos/${encodeURIComponent(id)}`, {
    Authorization: options.keys.pexels ?? "",
  })) as Raw;
  return data?.id ? pexelsPhoto(data, "") : null;
}

// ---------------------------------------------------------------------------
// Unsplash
// ---------------------------------------------------------------------------

const unsplashHeaders = (options: StockOptions) => ({
  Authorization: `Client-ID ${options.keys.unsplash ?? ""}`,
  "Accept-Version": "v1",
});

function unsplashPhoto(p: Raw, query: string, appName: string | undefined): PhotoCandidate {
  return {
    key: `unsplash:${p.id}`,
    provider: "unsplash",
    id: String(p.id),
    description: clean(p.alt_description || p.description) || query,
    width: p.width,
    height: p.height,
    thumbUrl: p.urls?.small,
    hotlinkUrl: `${p.urls.raw}&w=1600&q=80&fit=crop&auto=format`,
    downloadLocation: p.links?.download_location,
    pageUrl: unsplashLink(p.links.html, appName),
    providerUrl: unsplashLink("https://unsplash.com/", appName),
    creator: clean(p.user?.name) || "Unknown photographer",
    creatorUrl: p.user?.links?.html ? unsplashLink(p.user.links.html, appName) : undefined,
    licence: "Unsplash License",
    licenceUrl: "https://unsplash.com/license",
  };
}

async function searchUnsplash(query: string, perPage: number, options: StockOptions) {
  const url = new URL("https://api.unsplash.com/search/photos");
  url.searchParams.set("query", query);
  url.searchParams.set("orientation", "landscape");
  url.searchParams.set("content_filter", "high");
  url.searchParams.set("per_page", String(perPage));
  const data = (await getter(options)(url.toString(), unsplashHeaders(options))) as Raw;
  return ((data.results ?? []) as Raw[])
    .filter((p) => p.width >= MIN_WIDTH)
    .map((p) => unsplashPhoto(p, query, options.keys.unsplashAppName));
}

async function lookupUnsplash(id: string, options: StockOptions) {
  const data = (await getter(options)(
    `https://api.unsplash.com/photos/${encodeURIComponent(id)}`,
    unsplashHeaders(options),
  )) as Raw;
  return data?.id ? unsplashPhoto(data, "", options.keys.unsplashAppName) : null;
}

/** Unsplash's terms: report each use of a photo (fire and forget; failures are only logged). */
export async function reportUnsplashDownload(photo: PhotoCandidate, options: StockOptions): Promise<void> {
  if (photo.provider !== "unsplash" || !photo.downloadLocation) return;
  if (!/^https:\/\/api\.unsplash\.com\//.test(photo.downloadLocation)) return;
  await fetchJson(photo.downloadLocation, unsplashHeaders(options));
}

// ---------------------------------------------------------------------------
// Openverse
// ---------------------------------------------------------------------------

function openverseUsable(p: Raw) {
  return (
    OPENVERSE_LICENCES.has(String(p.license).toLowerCase()) &&
    p.width >= MIN_PHOTO_WIDTH &&
    isLandscape(p.width, p.height) &&
    !p.mature
  );
}

function openversePhoto(p: Raw, query: string): PhotoCandidate {
  const licence = String(p.license).toLowerCase();
  const licenceName = ["cc0", "pdm"].includes(licence)
    ? licence.toUpperCase()
    : `CC ${licence.toUpperCase()} ${p.license_version ?? ""}`.trim();
  return {
    key: `openverse:${p.id}`,
    provider: "openverse",
    id: String(p.id),
    description: clean(p.title) || query,
    title: clean(p.title) || undefined,
    width: p.width,
    height: p.height,
    thumbUrl: p.thumbnail ?? p.url,
    sourceUrl: p.url,
    pageUrl: p.foreign_landing_url ?? `https://openverse.org/image/${p.id}`,
    creator: clean(p.creator) || "Unknown author",
    creatorUrl: p.creator_url ?? undefined,
    licence: licenceName,
    licenceUrl: p.license_url ?? undefined,
  };
}

async function searchOpenverse(query: string, perPage: number, options: StockOptions) {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", query);
  url.searchParams.set("license_type", "commercial,modification");
  url.searchParams.set("mature", "false");
  // No category/aspect_ratio filters: most Flickr photos carry neither, and filtering on them leaves
  // almost nothing. Landscape is checked from width and height instead.
  url.searchParams.set("page_size", "20");
  const data = (await getter(options)(url.toString(), {})) as Raw;
  return ((data.results ?? []) as Raw[])
    .filter(openverseUsable)
    .slice(0, perPage)
    .map((p) => openversePhoto(p, query));
}

async function lookupOpenverse(id: string, options: StockOptions) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const data = (await getter(options)(`https://api.openverse.org/v1/images/${id}/`, {})) as Raw;
  return data?.id && openverseUsable(data) ? openversePhoto(data, "") : null;
}

// ---------------------------------------------------------------------------
// Pixabay
// ---------------------------------------------------------------------------

function pixabayPhoto(p: Raw, query: string): PhotoCandidate {
  // largeImageURL is at most 1280 px wide (full size needs extra approval from Pixabay).
  const width = Math.min(p.imageWidth, 1280);
  return {
    key: `pixabay:${p.id}`,
    provider: "pixabay",
    id: String(p.id),
    description: clean(p.tags) || query,
    width,
    height: Math.round((p.imageHeight * width) / p.imageWidth),
    thumbUrl: p.webformatURL,
    sourceUrl: p.largeImageURL,
    pageUrl: p.pageURL,
    creator: clean(p.user) || "Unknown photographer",
    creatorUrl:
      p.user && p.user_id ? `https://pixabay.com/users/${encodeURIComponent(p.user)}-${p.user_id}/` : undefined,
    licence: "Pixabay Content License",
    licenceUrl: "https://pixabay.com/service/license-summary/",
  };
}

async function pixabayHits(params: URLSearchParams, options: StockOptions): Promise<Raw[]> {
  const url = `https://pixabay.com/api/?key=${encodeURIComponent(options.keys.pixabay ?? "")}&${params}`;
  const data = (await getter(options)(url, {}, `pixabay?${params}`)) as Raw;
  return data.hits ?? [];
}

async function searchPixabay(query: string, perPage: number, options: StockOptions) {
  const params = new URLSearchParams({
    q: query.slice(0, 100),
    image_type: "photo",
    orientation: "horizontal",
    safesearch: "true",
    min_width: String(MIN_WIDTH),
    per_page: String(Math.max(3, Math.min(perPage * 2, 200))),
  });
  return (await pixabayHits(params, options)).slice(0, perPage).map((p) => pixabayPhoto(p, query));
}

async function lookupPixabay(id: string, options: StockOptions) {
  if (!/^\d+$/.test(id)) return null;
  const [hit] = await pixabayHits(new URLSearchParams({ id }), options);
  return hit ? pixabayPhoto(hit, "") : null;
}

// ---------------------------------------------------------------------------
// Wikimedia Commons
// ---------------------------------------------------------------------------

/** Wikimedia licence names that allow commercial use and changes, e.g. "CC BY-SA 4.0", "CC0", "Public domain". */
export function wikimediaLicenceOk(name: unknown): boolean {
  const n = String(name ?? "").trim();
  if (/\b(nc|nd)\b|non-?commercial|no ?deriv|fair use|gfdl/i.test(n)) return false;
  return /^(cc0|public domain|pd\b|cc[ -]by(-sa)?([ -]\d|$))/i.test(n);
}

const WIKIMEDIA_INFO = {
  prop: "imageinfo",
  iiprop: "url|size|mime|extmetadata",
  iiurlwidth: "1600",
  iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ImageDescription|ObjectName|Restrictions",
  iiextmetadatalanguage: "en",
};

function wikimediaUsable(page: Raw): boolean {
  const info = page.imageinfo?.[0];
  if (!info || !["image/jpeg", "image/png", "image/webp"].includes(info.mime)) return false;
  if (info.width < MIN_PHOTO_WIDTH || !isLandscape(info.width, info.height)) return false;
  const meta = info.extmetadata ?? {};
  // Restrictions flags personality rights, trademarks and the like: skip those photos.
  return wikimediaLicenceOk(meta.LicenseShortName?.value) && !stripHtml(meta.Restrictions?.value);
}

function wikimediaPhoto(page: Raw): PhotoCandidate {
  const info = page.imageinfo[0];
  const meta = info.extmetadata ?? {};
  const artistHtml = String(meta.Artist?.value ?? "");
  const artistHref = artistHtml.match(/href="([^"]+)"/)?.[1];
  const fileTitle = String(page.title)
    .replace(/^File:/, "")
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/_/g, " ");
  const description =
    stripHtml(meta.ImageDescription?.value).slice(0, 160) || stripHtml(meta.ObjectName?.value) || fileTitle;
  const source = info.thumburl ?? info.url;
  return {
    key: `wikimedia:${page.pageid}`,
    provider: "wikimedia",
    id: String(page.pageid),
    description,
    title: stripHtml(meta.ObjectName?.value) || fileTitle,
    width: info.thumbwidth ?? info.width,
    height: info.thumbheight ?? info.height,
    // Thumbnails come in set widths (a 1600 px request comes back as 1920); 500 px is one of them.
    thumbUrl: String(source).replace(/\/\d+px-/, "/500px-"),
    sourceUrl: source,
    pageUrl: info.descriptionurl,
    // Authors often add their website in brackets after the name: keep the name only.
    creator: stripHtml(artistHtml).replace(/\s*\(\s*https?:\/\/[^)]*\)/g, "").trim() || "Unknown author",
    creatorUrl: artistHref ? (artistHref.startsWith("//") ? `https:${artistHref}` : artistHref) : undefined,
    licence: clean(meta.LicenseShortName?.value),
    licenceUrl: meta.LicenseUrl?.value || undefined,
  };
}

function wikimediaUrl(params: Record<string, string>) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  for (const [k, v] of Object.entries({ action: "query", format: "json", formatversion: "2", ...params })) {
    url.searchParams.set(k, v);
  }
  return url.toString();
}

async function searchWikimedia(query: string, perPage: number, options: StockOptions) {
  const url = wikimediaUrl({
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: "30",
    ...WIKIMEDIA_INFO,
  });
  const data = (await getter(options)(url, {})) as Raw;
  return ((data.query?.pages ?? []) as Raw[])
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .filter(wikimediaUsable)
    .slice(0, perPage)
    .map(wikimediaPhoto);
}

async function lookupWikimedia(id: string, options: StockOptions) {
  if (!/^\d+$/.test(id)) return null;
  const data = (await getter(options)(wikimediaUrl({ pageids: id, ...WIKIMEDIA_INFO }), {})) as Raw;
  const page = (data.query?.pages ?? [])[0];
  return page && !page.missing && wikimediaUsable(page) ? wikimediaPhoto(page) : null;
}

// ---------------------------------------------------------------------------
// Search and lookup
// ---------------------------------------------------------------------------

const getter = (options: StockOptions) => options.getJson ?? defaultGetJson;

type Searcher = (query: string, perPage: number, options: StockOptions) => Promise<PhotoCandidate[]>;
type Looker = (id: string, options: StockOptions) => Promise<PhotoCandidate | null>;

const SEARCHERS: Record<StockProvider, Searcher> = {
  pexels: searchPexels,
  unsplash: searchUnsplash,
  pixabay: searchPixabay,
  openverse: searchOpenverse,
  wikimedia: searchWikimedia,
};

const LOOKUPS: Record<StockProvider, Looker> = {
  pexels: lookupPexels,
  unsplash: lookupUnsplash,
  pixabay: lookupPixabay,
  openverse: lookupOpenverse,
  wikimedia: lookupWikimedia,
};

export const isStockProvider = (value: string): value is StockProvider => value in SEARCHERS;

/**
 * Search each stock library for one query (the catalogue is not searched here: see catalogueIndex).
 * One library's error is reported, not thrown, so a missing or rate-limited library doesn't stop the post.
 */
export async function searchPhotos(
  query: string,
  { providers, perProvider = 5, exclude = new Set<string>(), ...options }: StockOptions & {
    providers: readonly string[];
    perProvider?: number;
    exclude?: Set<string>;
  },
): Promise<{ candidates: PhotoCandidate[]; errors: string[] }> {
  const searchable = providers.filter(isStockProvider);
  const results = await Promise.allSettled(searchable.map((p) => SEARCHERS[p](query, perProvider, options)));
  const candidates: PhotoCandidate[] = [];
  const errors: string[] = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      for (const c of result.value) if (!exclude.has(c.key)) candidates.push(c);
    } else {
      errors.push(`${searchable[i]}: ${result.reason?.message ?? result.reason}`);
    }
  });
  return { candidates, errors };
}

/** Splits "pexels:123" into its library and id; null for anything else. */
export function parsePhotoKey(key: string): { provider: PhotoProvider; id: string } | null {
  const match = /^([a-z]+):([\w-]{1,64})$/.exec(String(key ?? "").trim());
  if (!match) return null;
  const provider = match[1];
  if (provider !== "catalogue" && !isStockProvider(provider)) return null;
  return { provider: provider as PhotoProvider, id: match[2] };
}

/** A stock photo, looked up again by its key. null when it is gone or no longer usable. */
export async function lookupPhoto(key: string, options: StockOptions): Promise<PhotoCandidate | null> {
  const parsed = parsePhotoKey(key);
  if (!parsed || parsed.provider === "catalogue") return null;
  return LOOKUPS[parsed.provider](parsed.id, options);
}

/** A cheap call that fails when a library's key is wrong. */
export async function testPhotoKey(provider: "pexels" | "unsplash" | "pixabay", key: string): Promise<void> {
  const options: StockOptions = { keys: { [provider]: key }, getJson: (url, headers) => fetchJson(url, headers) };
  await SEARCHERS[provider]("pho", 3, options);
}

/**
 * Downloads a chosen photo's file (images only, at most 15 MB). The URL must come from lookupPhoto
 * or the catalogue, never from the model.
 */
export async function downloadPhoto(url: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  if (!/^https:\/\//.test(url)) throw new Error("Photos are only downloaded over https.");
  const response = await fetch(url, {
    headers: { "User-Agent": USER_AGENT },
    redirect: "follow",
    signal: AbortSignal.timeout(60_000),
  });
  if (!response.ok) throw new Error(`${response.status} downloading ${new URL(url).host}`);
  const contentType = (response.headers.get("content-type") ?? "").split(";")[0].trim();
  if (!contentType.startsWith("image/")) throw new Error(`Not an image (${contentType || "no content-type"}).`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_PHOTO_BYTES) throw new Error("The photo is over 15 MB.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.byteLength > MAX_PHOTO_BYTES) throw new Error("The photo is over 15 MB.");
  return { bytes, contentType };
}

// ---------------------------------------------------------------------------
// Catalogue: photos of our own products
// ---------------------------------------------------------------------------

const CATALOGUE_KIND_LABEL: Record<CatalogueKind, string> = {
  menu: "Menu item",
  catering: "Catering pack",
  wholesale: "Wholesale product",
};
const CATALOGUE_PLACE: Record<CatalogueKind, string> = {
  menu: "our menu",
  catering: "our catering menu",
  wholesale: "our wholesale range",
};

export type CatalogueEntry = {
  id: string;
  kind: CatalogueKind;
  name: string;
  category: string;
  description: string;
  imageUrl: string;
  /** The site page a caption links to. */
  path: string;
};

/** The largest size in a product's image_urls ({"256": url, …, "1920": url}), else image_url. https only. */
export function largestImageUrl(imageUrls: unknown, fallback?: unknown): string | null {
  const sizes = Object.entries((imageUrls ?? {}) as Record<string, unknown>)
    .filter(([size, url]) => /^\d+$/.test(size) && typeof url === "string" && /^https:\/\//.test(url.trim()))
    .sort((a, b) => Number(b[0]) - Number(a[0]));
  if (sizes.length) return String(sizes[0][1]).trim();
  const single = typeof fallback === "string" ? fallback.trim() : "";
  return /^https:\/\//.test(single) ? single : null;
}

/** A smaller size from image_urls for looking at (about 512 px), else the largest. */
export function smallImageUrl(imageUrls: unknown, fallback?: unknown): string | null {
  const sizes = Object.entries((imageUrls ?? {}) as Record<string, unknown>)
    .filter(([size, url]) => /^\d+$/.test(size) && typeof url === "string" && /^https:\/\//.test(url.trim()))
    .sort((a, b) => Number(a[0]) - Number(b[0]));
  const small = sizes.find(([size]) => Number(size) >= 400) ?? sizes.at(-1);
  return small ? String(small[1]).trim() : largestImageUrl(imageUrls, fallback);
}

/**
 * Products that have a usable photo, one entry per photo (size variants often share one).
 */
export function catalogueIndex(
  products: Array<{
    id: number | string;
    kind: string;
    name: string;
    category?: string | null;
    description?: string | null;
    imageUrls?: unknown;
    imageUrl?: string | null;
    path: string;
  }>,
): CatalogueEntry[] {
  const seen = new Set<string>();
  const entries: CatalogueEntry[] = [];
  for (const p of products) {
    const imageUrl = largestImageUrl(p.imageUrls, p.imageUrl);
    if (!imageUrl || seen.has(imageUrl) || !(p.kind in CATALOGUE_KIND_LABEL)) continue;
    seen.add(imageUrl);
    entries.push({
      id: String(p.id),
      kind: p.kind as CatalogueKind,
      name: clean(p.name),
      category: clean(p.category),
      description: clean(p.description),
      imageUrl,
      path: p.path,
    });
  }
  return entries;
}

/** One line of a catalogue list. */
export function catalogueLine(entry: CatalogueEntry): string {
  return `${entry.id} | ${CATALOGUE_KIND_LABEL[entry.kind]}: ${entry.name}${entry.category ? ` | ${entry.category}` : ""}`;
}

/** A catalogue photo as a candidate, once its real size is known. */
export function catalogueCandidate(
  entry: CatalogueEntry,
  size: { width: number; height: number },
  thumbUrl = entry.imageUrl,
): PhotoCandidate {
  return {
    key: `catalogue:${entry.id}`,
    provider: "catalogue",
    id: entry.id,
    kind: entry.kind,
    title: entry.name,
    description: `${CATALOGUE_KIND_LABEL[entry.kind]}: ${entry.name} (${entry.path})${
      entry.description ? `: ${entry.description.slice(0, 140)}` : ""
    }`,
    width: size.width,
    height: size.height,
    thumbUrl,
    sourceUrl: entry.imageUrl,
    pageUrl: entry.path,
    creator: "Saigon Express",
    licence: "Our own photo",
  };
}

// ---------------------------------------------------------------------------
// Credits
// ---------------------------------------------------------------------------

function escapeHtml(text: string) {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function link(href: string | undefined, text: string) {
  const safe = escapeHtml(String(text));
  if (!href || !/^(https:\/\/|\/)/.test(href)) return safe;
  return `<a href="${String(href).replace(/&/g, "&amp;").replace(/"/g, "&quot;")}">${safe}</a>`;
}

/** Credit line (HTML) in the form each licence asks for. */
export function photoCreditHtml(photo: PhotoCandidate, prefix = "Photo"): string {
  if (photo.provider === "catalogue") {
    // Our own photo: name the product and link its page (a site-relative path).
    return `${prefix}: ${link(photo.pageUrl, photo.title ?? photo.description)} from ${
      CATALOGUE_PLACE[photo.kind ?? "menu"] ?? "our menu"
    }`;
  }
  const creator = link(photo.creatorUrl, photo.creator);
  if (photo.provider === "unsplash") {
    return `${prefix}: ${creator} on ${link(photo.providerUrl ?? "https://unsplash.com/", "Unsplash")}`;
  }
  if (photo.provider === "pexels") return `${prefix}: ${creator} on ${link("https://www.pexels.com/", "Pexels")}`;
  if (photo.provider === "pixabay") return `${prefix}: ${creator} on ${link(photo.pageUrl, "Pixabay")}`;
  // Creative Commons (Openverse, Wikimedia Commons): title, author and licence.
  const credit = `${prefix}: ${link(photo.pageUrl, photo.title ?? photo.description)} by ${creator}, ${link(
    photo.licenceUrl,
    photo.licence,
  )}`;
  return photo.provider === "wikimedia" ? `${credit}, via Wikimedia Commons` : credit;
}

/** Short text form for logs and the model's candidate list. */
export function describeCandidate(photo: PhotoCandidate): string {
  // Stock results are all landscape; catalogue photos can be square (packshots, platters).
  const shape = isLandscape(photo.width, photo.height)
    ? ""
    : photo.width >= photo.height * 0.9
      ? " square"
      : " portrait";
  return `${photo.key} | ${PROVIDER_LABEL[photo.provider]} | ${photo.width}x${photo.height}${shape} | ${photo.description}`;
}
