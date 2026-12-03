/**
 * `user_profiles.avatar_url` is written by two apps in two formats:
 *
 * - the member portal (`views/MemberProfile.tsx`) stores a full public URL in the
 *   customer Supabase bucket;
 * - the admin dashboard (`admin/src/pages/UserProfile.tsx`) stores a bare object
 *   path such as `avatars/<user-id>/avatar.jpg`. The object is in the R2 media
 *   bucket, or, for avatars uploaded before the admin moved to R2, in the site's
 *   Supabase bucket.
 *
 * A bare path cannot be handed to `next/image`, so it is expanded here into the
 * public URLs it may live at, most likely first.
 */

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(
  /\/+$/,
  "",
);
const SUPABASE_SITE_BUCKET = process.env.NEXT_PUBLIC_SUPABASE_STORAGE_BUCKET ?? "";
const SUPABASE_PUBLIC_OBJECT_PATH = "/storage/v1/object/public/";

/** Public base of the R2 media bucket (the admin's `VITE_R2_PUBLIC_URL`). */
const MEDIA_CDN_URL = "https://cdn.saigonexpress.com.au";

/** CDN hosts listed in `next.config.ts` `images.remotePatterns`. */
const CDN_IMAGE_HOSTS = new Set([
  "cdn.saigonexpress.com.au",
  "cdn.saigonexpresstasmania.com.au",
]);

export type AvatarSource = {
  url: string;
  /**
   * True when the URL is outside `images.remotePatterns`. `next/image` throws
   * for such a host in development, so the image is served as is instead.
   */
  unoptimized: boolean;
};

function isOptimizableImageUrl(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  if (CDN_IMAGE_HOSTS.has(url.hostname)) return true;
  return (
    (url.hostname === "supabase.co" || url.hostname.endsWith(".supabase.co")) &&
    url.pathname.startsWith(SUPABASE_PUBLIC_OBJECT_PATH)
  );
}

function toSource(href: string): AvatarSource | null {
  try {
    const url = new URL(href);
    return { url: url.href, unoptimized: !isOptimizableImageUrl(url) };
  } catch {
    return null;
  }
}

/**
 * Candidate image URLs for a stored avatar value, in the order to try them.
 * Empty when there is no usable avatar.
 */
export function resolveAvatarSources(
  value: string | null | undefined,
): AvatarSource[] {
  const raw = value?.trim();
  if (!raw) return [];

  if (/^(data|blob):/i.test(raw)) {
    return [{ url: raw, unoptimized: true }];
  }

  if (/^https?:\/\//i.test(raw) || raw.startsWith("//")) {
    const source = toSource(raw.startsWith("//") ? `https:${raw}` : raw);
    return source ? [source] : [];
  }

  // Anything else is a storage object path.
  const objectPath = raw.split(/[?#]/)[0].replace(/^\/+/, "");
  if (!objectPath) return [];
  const encodedPath = encodeURI(objectPath);

  const candidates = [`${MEDIA_CDN_URL}/${encodedPath}`];
  if (SUPABASE_URL && SUPABASE_SITE_BUCKET) {
    candidates.push(
      `${SUPABASE_URL}${SUPABASE_PUBLIC_OBJECT_PATH}${SUPABASE_SITE_BUCKET}/${encodedPath}`,
    );
  }

  return candidates
    .map(toSource)
    .filter((source): source is AvatarSource => source !== null);
}
