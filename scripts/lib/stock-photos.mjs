/**
 * Photo search for generated blog posts: our own product catalogue, plus the free stock libraries
 * Pexels, Unsplash, Pixabay, Openverse and Wikimedia Commons.
 *
 * Catalogue: photos of published, available products (menu items, catering packs, wholesale products)
 * that the generator loads from public.products and passes in as `catalogue` (see searchCatalogue).
 * No key needed. They may be reused across posts, and the caption names and links the product.
 *
 * Env (.env.local):
 *   PEXELS_API_KEY        https://www.pexels.com/api/  (free; Pexels has paused new keys, Dec 2026)
 *   UNSPLASH_ACCESS_KEY   https://unsplash.com/developers  (free; "Access Key" of your app)
 *   UNSPLASH_APP_NAME     Your Unsplash app's name, used in the required credit links (utm_source)
 *   PIXABAY_API_KEY       https://pixabay.com/api/docs/  (free; shown there once you're logged in)
 *   Openverse and Wikimedia Commons need no key.
 *
 * How each provider's photos are used:
 *   - Catalogue, Pexels, Pixabay, Openverse and Wikimedia Commons: downloaded, resized with sharp and
 *     uploaded to our R2 CDN (blog-posts/generated/<slug>/...), so next/image serves them from an allowed
 *     host. Pixabay's terms forbid permanent hotlinking, so this is required there. Catalogue photos are
 *     on our CDN already; the copy keeps the post intact if a product's photo is replaced or deleted.
 *   - Unsplash: the API terms require linking to Unsplash's own image URLs (images.unsplash.com,
 *     allowed in next.config.ts) and reporting each use to the photo's download_location.
 *   - Pixabay asks for API responses to be cached for 24 hours: see cachedJson().
 *   - Openverse and Wikimedia Commons: only licences that allow commercial use and changes (CC0,
 *     public domain, CC BY, CC BY-SA); the credit names the author and licence, as CC BY requires.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { buildR2PublicUrl, requireR2Config, uploadR2Object } from "./r2-client.mjs";

const USER_AGENT = "blog-photo-search/1.0 (Node script)";
const MIN_WIDTH = 1200;
// Openverse reports the size of the copy it indexes, often 1024 px for Flickr; enough for the article hero.
const OPENVERSE_MIN_WIDTH = 1000;
// Openverse licences that allow commercial use and resizing. Each needs a credit (cc0/pdm don't, we credit anyway).
const OPENVERSE_LICENCES = new Set(["cc0", "pdm", "by", "by-sa"]);
const CACHE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../refs/blog-generator/cache");
const DAY_MS = 24 * 60 * 60 * 1000;

// The catalogue comes first, so our own photos head each brief's candidate list.
export const PROVIDERS = ["catalogue", "pexels", "unsplash", "pixabay", "openverse", "wikimedia"];

const PROVIDER_LABEL = {
  catalogue: "Saigon Express catalogue",
  pexels: "Pexels",
  unsplash: "Unsplash",
  pixabay: "Pixabay",
  openverse: "Openverse",
  wikimedia: "Wikimedia Commons",
};

const REQUIRED_KEY = { pexels: "PEXELS_API_KEY", unsplash: "UNSPLASH_ACCESS_KEY", pixabay: "PIXABAY_API_KEY" };

/** Providers that can run now: the requested ones that have a key (catalogue, Openverse and Wikimedia need none). */
export function availableProviders(requested = "auto") {
  const want = requested === "auto" ? PROVIDERS : String(requested).split(",").map((p) => p.trim());
  const unknown = want.filter((p) => !PROVIDERS.includes(p));
  if (unknown.length) throw new Error(`Unknown photo provider: ${unknown.join(", ")} (use ${PROVIDERS.join(", ")} or auto)`);
  const ready = [];
  const skipped = [];
  for (const provider of want) {
    const keyName = REQUIRED_KEY[provider];
    if (keyName && !process.env[keyName]) skipped.push(`${provider} (no ${keyName})`);
    else ready.push(provider);
  }
  return { ready, skipped };
}

async function getJson(url, headers = {}) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json", ...headers } });
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new Error(`${response.status} ${response.statusText} from ${new URL(url).host}: ${body.slice(0, 200)}`);
  }
  return response.json();
}

/**
 * On-disk cache (refs/blog-generator/cache) for JSON values. `cacheKey` must not contain secrets:
 * it is hashed into the file name.
 */
async function cached(cacheKey, maxAgeMs, compute) {
  const file = path.join(CACHE_DIR, `${crypto.createHash("sha1").update(cacheKey).digest("hex")}.json`);
  try {
    if (Date.now() - fs.statSync(file).mtimeMs < maxAgeMs) return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    // Not cached yet, or unreadable: compute again.
  }
  const data = await compute();
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data), "utf8");
  return data;
}

/** getJson with the on-disk cache. */
function cachedJson(url, cacheKey, maxAgeMs = DAY_MS) {
  return cached(cacheKey, maxAgeMs, () => getJson(url));
}

function clean(text) {
  return String(text ?? "").replace(/\s+/g, " ").trim();
}

/** Plain text from the small HTML snippets Wikimedia puts in its metadata. */
function stripHtml(html) {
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

async function searchPexels(query, perPage) {
  const url = new URL("https://api.pexels.com/v1/search");
  url.searchParams.set("query", query);
  url.searchParams.set("orientation", "landscape");
  url.searchParams.set("per_page", String(perPage));
  const data = await getJson(url, { Authorization: process.env.PEXELS_API_KEY });
  return (data.photos ?? [])
    .filter((p) => p.width >= MIN_WIDTH)
    .map((p) => ({
      key: `pexels:${p.id}`,
      provider: "pexels",
      id: String(p.id),
      description: clean(p.alt) || query,
      width: p.width,
      height: p.height,
      previewUrl: p.src?.large ?? p.src?.medium,
      sourceUrl: `${p.src.original}?auto=compress&cs=tinysrgb&w=2000`,
      pageUrl: p.url,
      creator: clean(p.photographer) || "Unknown photographer",
      creatorUrl: p.photographer_url,
      licence: "Pexels License",
      licenceUrl: "https://www.pexels.com/license/",
    }));
}

function unsplashLink(url) {
  const appName = process.env.UNSPLASH_APP_NAME || "blog";
  const u = new URL(url);
  u.searchParams.set("utm_source", appName);
  u.searchParams.set("utm_medium", "referral");
  return u.toString();
}

async function searchUnsplash(query, perPage) {
  const url = new URL("https://api.unsplash.com/search/photos");
  url.searchParams.set("query", query);
  url.searchParams.set("orientation", "landscape");
  url.searchParams.set("content_filter", "high");
  url.searchParams.set("per_page", String(perPage));
  const data = await getJson(url, {
    Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}`,
    "Accept-Version": "v1",
  });
  return (data.results ?? [])
    .filter((p) => p.width >= MIN_WIDTH)
    .map((p) => ({
      key: `unsplash:${p.id}`,
      provider: "unsplash",
      id: String(p.id),
      description: clean(p.alt_description || p.description) || query,
      width: p.width,
      height: p.height,
      previewUrl: p.urls?.small,
      hotlinkUrl: `${p.urls.raw}&w=1600&q=80&fit=crop&auto=format`,
      downloadLocation: p.links?.download_location,
      pageUrl: unsplashLink(p.links.html),
      creator: clean(p.user?.name) || "Unknown photographer",
      creatorUrl: p.user?.links?.html ? unsplashLink(p.user.links.html) : undefined,
      licence: "Unsplash License",
      licenceUrl: "https://unsplash.com/license",
    }));
}

async function searchOpenverse(query, perPage) {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", query);
  url.searchParams.set("license_type", "commercial,modification");
  url.searchParams.set("mature", "false");
  // No category/aspect_ratio filters: most Flickr photos carry neither, and filtering on them leaves
  // almost nothing. Landscape is checked below from width and height instead.
  url.searchParams.set("page_size", "20");
  const data = await getJson(url);
  return (data.results ?? [])
    .filter((p) => OPENVERSE_LICENCES.has(String(p.license).toLowerCase()))
    .filter((p) => p.width >= OPENVERSE_MIN_WIDTH && p.width >= p.height * 1.2)
    .slice(0, perPage)
    .map((p) => {
      const licence = String(p.license).toLowerCase();
      const licenceName = ["cc0", "pdm"].includes(licence)
        ? licence.toUpperCase()
        : `CC ${licence.toUpperCase()} ${p.license_version ?? ""}`.trim();
      return {
        key: `openverse:${p.id}`,
        provider: "openverse",
        id: String(p.id),
        description: clean(p.title) || query,
        width: p.width,
        height: p.height,
        previewUrl: p.thumbnail ?? p.url,
        sourceUrl: p.url,
        pageUrl: p.foreign_landing_url ?? `https://openverse.org/image/${p.id}`,
        creator: clean(p.creator) || "Unknown author",
        creatorUrl: p.creator_url ?? undefined,
        licence: licenceName,
        licenceUrl: p.license_url ?? undefined,
        source: p.source ?? p.provider,
      };
    });
}

async function searchPixabay(query, perPage) {
  const params = new URLSearchParams({
    q: query.slice(0, 100),
    image_type: "photo",
    orientation: "horizontal",
    safesearch: "true",
    min_width: String(MIN_WIDTH),
    per_page: String(Math.max(3, Math.min(perPage * 2, 200))),
  });
  const url = `https://pixabay.com/api/?key=${encodeURIComponent(process.env.PIXABAY_API_KEY)}&${params}`;
  const data = await cachedJson(url, `pixabay?${params}`);
  return (data.hits ?? []).slice(0, perPage).map((p) => {
    // largeImageURL is at most 1280 px wide (full size needs extra approval from Pixabay).
    const width = Math.min(p.imageWidth, 1280);
    return {
      key: `pixabay:${p.id}`,
      provider: "pixabay",
      id: String(p.id),
      description: clean(p.tags) || query,
      width,
      height: Math.round((p.imageHeight * width) / p.imageWidth),
      previewUrl: p.webformatURL,
      sourceUrl: p.largeImageURL,
      pageUrl: p.pageURL,
      creator: clean(p.user) || "Unknown photographer",
      creatorUrl: p.user && p.user_id ? `https://pixabay.com/users/${encodeURIComponent(p.user)}-${p.user_id}/` : undefined,
      licence: "Pixabay Content License",
      licenceUrl: "https://pixabay.com/service/license-summary/",
    };
  });
}

/** Wikimedia licence names that allow commercial use and changes, e.g. "CC BY-SA 4.0", "CC0", "Public domain". */
function wikimediaLicenceOk(name) {
  const n = String(name ?? "").trim();
  if (/\b(nc|nd)\b|non-?commercial|no ?deriv|fair use|gfdl/i.test(n)) return false;
  return /^(cc0|public domain|pd\b|cc[ -]by(-sa)?([ -]\d|$))/i.test(n);
}

async function searchWikimedia(query, perPage) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");
  for (const [k, v] of Object.entries({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrsearch: `${query} filetype:bitmap`,
    gsrnamespace: "6",
    gsrlimit: "30",
    prop: "imageinfo",
    iiprop: "url|size|mime|extmetadata",
    iiurlwidth: "1600",
    iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist|ImageDescription|ObjectName|Restrictions",
    iiextmetadatalanguage: "en",
  })) {
    url.searchParams.set(k, v);
  }
  const data = await getJson(url);
  return (data.query?.pages ?? [])
    .sort((a, b) => (a.index ?? 0) - (b.index ?? 0))
    .map((page) => ({ page, info: page.imageinfo?.[0] }))
    .filter(({ info }) => info && ["image/jpeg", "image/png", "image/webp"].includes(info.mime))
    .filter(({ info }) => info.width >= OPENVERSE_MIN_WIDTH && info.width >= info.height * 1.2)
    .filter(({ info }) => {
      const meta = info.extmetadata ?? {};
      // Restrictions flags personality rights, trademarks and the like: skip those photos.
      return wikimediaLicenceOk(meta.LicenseShortName?.value) && !stripHtml(meta.Restrictions?.value);
    })
    .slice(0, perPage)
    .map(({ page, info }) => {
      const meta = info.extmetadata ?? {};
      const artistHtml = String(meta.Artist?.value ?? "");
      const artistHref = artistHtml.match(/href="([^"]+)"/)?.[1];
      const fileTitle = String(page.title).replace(/^File:/, "").replace(/\.[a-z0-9]+$/i, "").replace(/_/g, " ");
      const description = stripHtml(meta.ImageDescription?.value).slice(0, 160) || stripHtml(meta.ObjectName?.value) || fileTitle;
      return {
        key: `wikimedia:${page.pageid}`,
        provider: "wikimedia",
        id: String(page.pageid),
        description,
        title: stripHtml(meta.ObjectName?.value) || fileTitle,
        width: info.thumbwidth ?? info.width,
        height: info.thumbheight ?? info.height,
        previewUrl: info.thumburl ?? info.url,
        sourceUrl: info.thumburl ?? info.url,
        pageUrl: info.descriptionurl,
        creator: stripHtml(artistHtml) || "Unknown author",
        creatorUrl: artistHref ? (artistHref.startsWith("//") ? `https:${artistHref}` : artistHref) : undefined,
        licence: clean(meta.LicenseShortName?.value),
        licenceUrl: meta.LicenseUrl?.value || undefined,
      };
    });
}

const SEARCHERS = {
  pexels: searchPexels,
  unsplash: searchUnsplash,
  pixabay: searchPixabay,
  openverse: searchOpenverse,
  wikimedia: searchWikimedia,
};

/**
 * Search every stock provider for one query (the catalogue isn't searched by text: see
 * catalogueIndex). Errors from one provider are reported, not thrown, so a missing or rate-limited
 * provider doesn't stop the post.
 * @returns {Promise<{candidates: object[], errors: string[]}>}
 */
export async function searchPhotos(query, { providers, perProvider = 5, exclude = new Set() }) {
  const searchable = providers.filter((p) => SEARCHERS[p]);
  const results = await Promise.allSettled(searchable.map((p) => SEARCHERS[p](query, perProvider)));
  const candidates = [];
  const errors = [];
  results.forEach((result, i) => {
    if (result.status === "fulfilled") {
      for (const c of result.value) if (!exclude.has(c.key)) candidates.push(c);
    } else {
      errors.push(`${searchable[i]}: ${result.reason?.message ?? result.reason}`);
    }
  });
  return { candidates, errors };
}

// ---------------------------------------------------------------------------
// Catalogue: photos of our own products
// ---------------------------------------------------------------------------
// Product names don't match stock-style queries well ("Spicy Seafood BBH", "San Choi Bao"), so the
// planner is shown the whole list (catalogueIndex → catalogueLine) and picks ids; catalogueCandidates
// then checks those photos' real size.

const CATALOGUE_KIND_LABEL = { menu: "Menu item", catering: "Catering pack", wholesale: "Wholesale product" };
const CATALOGUE_PLACE = { menu: "our menu", catering: "our catering menu", wholesale: "our wholesale range" };

/** The largest size in a product's image_urls ({"256": url, …, "1920": url}), else image_url. https only. */
function largestImageUrl(imageUrls, fallback) {
  const sizes = Object.entries(imageUrls ?? {})
    .filter(([size, url]) => /^\d+$/.test(size) && typeof url === "string" && /^https:\/\//.test(url.trim()))
    .sort((a, b) => Number(b[0]) - Number(a[0]));
  if (sizes.length) return sizes[0][1].trim();
  const single = typeof fallback === "string" ? fallback.trim() : "";
  return /^https:\/\//.test(single) ? single : null;
}

/**
 * Products that have a usable photo, one entry per photo (size variants often share one).
 * @param {{id: number|string, kind: "menu"|"catering"|"wholesale", name: string, category?: string,
 *   description?: string, imageUrls?: object, imageUrl?: string, path: string}[]} products
 *   `path` is the site page the caption links to.
 */
export function catalogueIndex(products) {
  const seen = new Set();
  const entries = [];
  for (const p of products) {
    const imageUrl = largestImageUrl(p.imageUrls, p.imageUrl);
    if (!imageUrl || seen.has(imageUrl) || !CATALOGUE_KIND_LABEL[p.kind]) continue;
    seen.add(imageUrl);
    entries.push({
      id: String(p.id),
      kind: p.kind,
      name: clean(p.name),
      category: clean(p.category),
      description: clean(p.description),
      imageUrl,
      path: p.path,
    });
  }
  return entries;
}

/** One line of the list the planner picks from. */
export function catalogueLine(entry) {
  return `${entry.id} | ${CATALOGUE_KIND_LABEL[entry.kind]}: ${entry.name}${entry.category ? ` | ${entry.category}` : ""}`;
}

/** Pixel size of an image (EXIF rotation applied), cached for 30 days by URL. */
function imageSize(url) {
  return cached(`size:${url}`, 30 * DAY_MS, async () => {
    const meta = await sharp(await downloadImage(url)).metadata();
    const rotated = (meta.orientation ?? 1) >= 5;
    return { width: rotated ? meta.height : meta.width, height: rotated ? meta.width : meta.height };
  });
}

/**
 * Turn the planner's picks into photo candidates. Photos under 1000 px wide are dropped.
 * @returns {Promise<{candidates: object[], dropped: string[]}>}
 */
export async function catalogueCandidates(entries, ids) {
  const byId = new Map(entries.map((e) => [e.id, e]));
  const picked = [...new Set((ids ?? []).map((id) => String(id).trim()))].map((id) => byId.get(id) ?? id);
  const dropped = [];
  const sized = await Promise.all(
    picked.map(async (entry) => {
      if (typeof entry === "string") {
        dropped.push(`${entry} (not in the catalogue list)`);
        return null;
      }
      try {
        const { width, height } = await imageSize(entry.imageUrl);
        if (width < OPENVERSE_MIN_WIDTH) {
          dropped.push(`${entry.name} (photo only ${width}x${height})`);
          return null;
        }
        return { entry, width, height };
      } catch (error) {
        dropped.push(`${entry.name} (${error.message})`);
        return null;
      }
    }),
  );
  const candidates = sized.filter(Boolean).map(({ entry, width, height }) => ({
    key: `catalogue:${entry.id}`,
    provider: "catalogue",
    id: entry.id,
    kind: entry.kind,
    title: entry.name,
    description: `${CATALOGUE_KIND_LABEL[entry.kind]}: ${entry.name} (${entry.path})${
      entry.description ? `: ${entry.description.slice(0, 140)}` : ""
    }`,
    width,
    height,
    previewUrl: entry.imageUrl,
    sourceUrl: entry.imageUrl,
    pageUrl: entry.path,
    creator: "Saigon Express",
    licence: "Our own photo",
  }));
  return { candidates, dropped };
}

function link(href, text) {
  const safe = String(text).replace(/&/g, "&amp;").replace(/</g, "&lt;");
  return href ? `<a href="${String(href).replace(/"/g, "&quot;")}">${safe}</a>` : safe;
}

/** Credit line (HTML, sanitized again later) in the form each licence asks for. */
export function photoCreditHtml(photo, prefix = "Photo") {
  if (photo.provider === "catalogue") {
    // Our own photo: name the product and link its page (a site-relative path).
    return `${prefix}: ${link(photo.pageUrl, photo.title)} from ${CATALOGUE_PLACE[photo.kind] ?? "our menu"}`;
  }
  const creator = link(photo.creatorUrl, photo.creator);
  if (photo.provider === "unsplash") {
    return `${prefix}: ${creator} on ${link(unsplashLink("https://unsplash.com/"), "Unsplash")}`;
  }
  if (photo.provider === "pexels") {
    return `${prefix}: ${creator} on ${link("https://www.pexels.com/", "Pexels")}`;
  }
  if (photo.provider === "pixabay") {
    return `${prefix}: ${creator} on ${link(photo.pageUrl, "Pixabay")}`;
  }
  // Creative Commons (Openverse, Wikimedia Commons): title, author and licence.
  const credit = `${prefix}: ${link(photo.pageUrl, photo.title ?? photo.description)} by ${creator}, ${link(photo.licenceUrl, photo.licence)}`;
  return photo.provider === "wikimedia" ? `${credit}, via Wikimedia Commons` : credit;
}

/** Short text form for the JSON log and the model's candidate list. */
export function describeCandidate(photo) {
  // Stock results are all landscape; catalogue photos can be square (packshots, platters).
  const shape = photo.width >= photo.height * 1.2 ? "" : photo.width >= photo.height * 0.9 ? " square" : " portrait";
  return `${photo.key} | ${PROVIDER_LABEL[photo.provider]} | ${photo.width}x${photo.height}${shape} | ${photo.description}`;
}

async function downloadImage(url) {
  const response = await fetch(url, { headers: { "User-Agent": USER_AGENT }, redirect: "follow" });
  if (!response.ok) throw new Error(`${response.status} downloading ${url}`);
  const type = response.headers.get("content-type") ?? "";
  if (!type.startsWith("image/")) throw new Error(`Not an image (${type || "no content-type"}): ${url}`);
  return Buffer.from(await response.arrayBuffer());
}

/**
 * Turn a chosen candidate into the URL stored in the post.
 * Unsplash is hotlinked and its download is reported; every other provider (catalogue included) is copied to R2.
 * With dryRun nothing is uploaded or reported and the provider's preview URL is returned.
 * @returns {Promise<{url: string, uploaded?: {path: string, publicUrl: string, fileName: string, uploadedAt: string}}>}
 */
export async function materializePhoto(photo, { slug, dryRun = false }) {
  if (photo.provider === "unsplash") {
    if (!dryRun && photo.downloadLocation) {
      await getJson(photo.downloadLocation, {
        Authorization: `Client-ID ${process.env.UNSPLASH_ACCESS_KEY}`,
        "Accept-Version": "v1",
      }).catch((error) => console.warn(`  ! Unsplash download report failed: ${error.message}`));
    }
    return { url: photo.hotlinkUrl };
  }

  if (dryRun) return { url: photo.previewUrl ?? photo.sourceUrl };

  const original = await downloadImage(photo.sourceUrl);
  let image = sharp(original).rotate();
  // Product packshots can be PNGs with a transparent background: put them on white.
  if (photo.provider === "catalogue") image = image.flatten({ background: "#ffffff" });
  const body = await image.resize({ width: 1600, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer();
  const safeId = String(photo.id).replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  const fileName = `${photo.provider}-${safeId}.webp`;
  const objectPath = `blog-posts/generated/${slug}/${fileName}`;
  await uploadR2Object(objectPath, body, "image/webp");
  const publicUrl = buildR2PublicUrl(requireR2Config().publicUrl, objectPath);
  return {
    url: publicUrl,
    uploaded: { path: objectPath, publicUrl, fileName, uploadedAt: new Date().toISOString() },
  };
}
