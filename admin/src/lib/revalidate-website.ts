/**
 * Clears cached data on the public website (POST /api/revalidate with the shared secret), so a
 * change made here shows there at once instead of when the cache expires.
 */
import { ENV } from '@/constants/env';
import { fetchSettingsByKeys } from '@/lib/settings';
import { revalidateFrontendCache } from '@/pages/Settings/tools';

/** Cache tags as in CACHE_TAGS (src/config/settings.ts), e.g. "blog-posts". */
export async function revalidateWebsite(tags: string[]): Promise<void> {
  const unique = [...new Set(tags)].filter(Boolean);
  if (unique.length === 0) return;
  const settings = await fetchSettingsByKeys(['site_url']);
  await revalidateFrontendCache({
    frontendUrl: settings.site_url?.trim() ?? '',
    revalidateToken: ENV.cacheRevalidateSecret ?? '',
    tags: unique,
  });
}
