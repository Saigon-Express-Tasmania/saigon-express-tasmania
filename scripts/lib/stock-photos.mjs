/**
 * Photos for generated blog posts, the Node side: the searchers, lookups and credits are shared with
 * the admin's Blog scope and the admin-seo Edge Function (supabase/functions/_shared/seo/stock-photos.ts);
 * this file adds what needs Node: a disk cache, image sizes and thumbnails with sharp, and copies on R2.
 *
 * Catalogue: photos of published, available products (menu items, catering packs, wholesale products)
 * that the generator loads from public.products. No key needed. They may be reused across posts, and
 * the caption names and links the product.
 *
 * Keys come from the admin's Settings → Blog & SEO (public.ai_settings), else from .env.local:
 *   PEXELS_API_KEY, UNSPLASH_ACCESS_KEY, UNSPLASH_APP_NAME, PIXABAY_API_KEY. Openverse and Wikimedia
 *   Commons need none.
 *
 * How each provider's photos are used:
 *   - Catalogue, Pexels, Pixabay, Openverse and Wikimedia Commons: downloaded, resized with sharp and
 *     uploaded to our R2 CDN (blog-posts/generated/<slug>/...), so next/image serves them from an allowed
 *     host. Pixabay's terms forbid permanent hotlinking, so this is required there. Catalogue photos are
 *     on our CDN already; the copy keeps the post intact if a product's photo is replaced or deleted.
 *   - Unsplash: the API terms require linking to Unsplash's own image URLs (images.unsplash.com,
 *     allowed in next.config.ts) and reporting each use to the photo's download_location.
 *   - Pixabay asks for API responses to be cached for 24 hours: the disk cache below does that.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import sharp from "sharp";

import { PHOTO_PROVIDERS, readyStockProviders } from "../../supabase/functions/_shared/seo/config.ts";
import {
  catalogueCandidate,
  downloadPhoto,
  fetchJson,
  MIN_PHOTO_WIDTH,
  reportUnsplashDownload,
  searchPhotos,
} from "../../supabase/functions/_shared/seo/stock-photos.ts";
import { buildR2PublicUrl, requireR2Config, uploadR2Object } from "./r2-client.mjs";

export {
  catalogueIndex,
  catalogueLine,
  describeCandidate,
  photoCreditHtml,
  smallImageUrl,
} from "../../supabase/functions/_shared/seo/stock-photos.ts";

const CACHE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../refs/blog-generator/cache");
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Providers that can run now: the requested ones (default: those switched on in the settings) that
 * have a key. The catalogue, Openverse and Wikimedia need none.
 */
export function availableProviders(requested, setup) {
  const want =
    !requested || requested === "auto"
      ? setup.config.photoProviders
      : String(requested)
          .split(",")
          .map((p) => p.trim())
          .filter(Boolean);
  const unknown = want.filter((p) => !PHOTO_PROVIDERS.includes(p));
  if (unknown.length) {
    throw new Error(`Unknown photo provider: ${unknown.join(", ")} (use ${PHOTO_PROVIDERS.join(", ")} or auto)`);
  }
  const { ready: stock, skipped } = readyStockProviders({
    ...setup,
    config: { ...setup.config, photoProviders: want },
  });
  return { ready: [...(want.includes("catalogue") ? ["catalogue"] : []), ...stock], skipped };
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

/** The shared searchers' options: keys from the settings, and a day's disk cache where they ask for one. */
export function stockOptions(setup) {
  return {
    keys: {
      pexels: setup.keys.pexels,
      unsplash: setup.keys.unsplash,
      pixabay: setup.keys.pixabay,
      unsplashAppName: setup.config.unsplashAppName,
    },
    getJson: (url, headers, cacheKey) =>
      cacheKey ? cached(cacheKey, DAY_MS, () => fetchJson(url, headers)) : fetchJson(url, headers),
  };
}

/** Stock photos for one query, from every ready library. Errors are returned per library. */
export function searchStock(query, { providers, perProvider = 4, exclude, setup }) {
  return searchPhotos(query, { providers, perProvider, exclude, ...stockOptions(setup) });
}

async function downloadImage(url) {
  return Buffer.from((await downloadPhoto(url)).bytes);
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
 * Catalogue entries as photo candidates, with their real size. Photos under 1000 px wide are dropped.
 * `thumbs` maps an entry id to a smaller copy for the writer to look at.
 * @returns {Promise<{candidates: object[], dropped: string[]}>}
 */
export async function catalogueCandidates(entries, thumbs = new Map()) {
  const dropped = [];
  const sized = await Promise.all(
    entries.map(async (entry) => {
      try {
        const size = await imageSize(entry.imageUrl);
        if (size.width < MIN_PHOTO_WIDTH) {
          dropped.push(`${entry.name} (photo only ${size.width}x${size.height})`);
          return null;
        }
        return catalogueCandidate(entry, size, thumbs.get(entry.id) ?? entry.imageUrl);
      } catch (error) {
        dropped.push(`${entry.name} (${error.message})`);
        return null;
      }
    }),
  );
  return { candidates: sized.filter(Boolean), dropped };
}

/**
 * A small JPEG of a candidate (at most 512 px wide) for the writer to look at, as an image block.
 * null when it can't be fetched: the writer then has only the description.
 */
export async function thumbnailBlock(photo) {
  const url = photo.thumbUrl || photo.sourceUrl;
  if (!url) return null;
  try {
    const body = await sharp(await downloadImage(url))
      .rotate()
      .flatten({ background: "#ffffff" })
      .resize({ width: 512, withoutEnlargement: true })
      .jpeg({ quality: 70 })
      .toBuffer();
    return { type: "image", source: { type: "base64", media_type: "image/jpeg", data: body.toString("base64") } };
  } catch {
    return null;
  }
}

/**
 * Turn a chosen candidate into the URL stored in the post.
 * Unsplash is hotlinked and its download is reported; every other provider (catalogue included) is copied to R2.
 * With dryRun nothing is uploaded or reported and the provider's preview URL is returned.
 * @returns {Promise<{url: string, uploaded?: {path: string, publicUrl: string, fileName: string, uploadedAt: string}}>}
 */
export async function materializePhoto(photo, { slug, setup, dryRun = false }) {
  if (photo.provider === "unsplash") {
    if (!dryRun) {
      await reportUnsplashDownload(photo, stockOptions(setup)).catch((error) =>
        console.warn(`  ! Unsplash download report failed: ${error.message}`),
      );
    }
    return { url: photo.hotlinkUrl };
  }

  if (dryRun) return { url: photo.thumbUrl ?? photo.sourceUrl };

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
