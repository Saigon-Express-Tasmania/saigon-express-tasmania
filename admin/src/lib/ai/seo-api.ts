/**
 * Calls to the admin-seo Edge Function (supabase/functions/admin-seo): stock photo search and
 * download, trend collection, Google Ads keyword data and the live sitemap. The function holds the
 * keys; this file never sees them.
 */
import { ENV } from '@/constants/env';
import type { KeywordMetrics } from '../../../../supabase/functions/_shared/seo/google-ads.ts';
import type { PhotoCandidate } from '../../../../supabase/functions/_shared/seo/stock-photos.ts';
import type { SourceResult } from '../../../../supabase/functions/_shared/seo/trend-sources.ts';
import { authHeaders } from './api';

const FUNCTION_URL = `${ENV.supabaseUrl.replace(/\/$/, '')}/functions/v1/admin-seo`;

async function call<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const response = await fetch(FUNCTION_URL, {
    method: 'POST',
    headers: await authHeaders(),
    body: JSON.stringify(body),
    signal,
  });
  let data: unknown = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = (data as { error?: string } | null)?.error;
    throw new Error(message || `The SEO service returned HTTP ${response.status}.`);
  }
  return data as T;
}

export type { KeywordMetrics, PhotoCandidate, SourceResult };

export function searchStockPhotos(
  params: { queries: string[]; perProvider?: number; exclude?: string[] },
  signal?: AbortSignal,
): Promise<{ candidates: PhotoCandidate[]; errors: string[]; skipped: string[] }> {
  return call({ action: 'photos.search', ...params }, signal);
}

export function lookupStockPhotos(
  keys: string[],
  signal?: AbortSignal,
): Promise<{ photos: PhotoCandidate[]; missing: string[] }> {
  return call({ action: 'photos.lookup', keys }, signal);
}

export type FetchedPhoto =
  | { photo: PhotoCandidate; url: string; base64?: undefined; contentType?: undefined }
  | { photo: PhotoCandidate; base64: string; contentType: string; url?: undefined };

/** Unsplash: the hotlink to store. Others: the file, to convert and upload. */
export function fetchStockPhoto(key: string, signal?: AbortSignal): Promise<FetchedPhoto> {
  return call({ action: 'photos.fetch', key }, signal);
}

export function refreshTrends(
  sources?: string[],
  signal?: AbortSignal,
): Promise<{ runId: number; sources: Record<string, SourceResult>; itemCount: number }> {
  return call({ action: 'trends.refresh', ...(sources ? { sources } : {}) }, signal);
}

export function keywordMetrics(
  keywords: string[],
  signal?: AbortSignal,
): Promise<{ location: string; metrics: KeywordMetrics[] }> {
  return call({ action: 'keywords.metrics', keywords }, signal);
}

export type KeywordIdea = {
  keyword: string;
  source: 'ads' | 'autocomplete';
  seed: string;
  volume: number | null;
  competition: string;
};

export function keywordIdeas(
  seeds: string[],
  signal?: AbortSignal,
): Promise<{ ideas: KeywordIdea[]; adsError: string | null }> {
  return call({ action: 'keywords.ideas', seeds }, signal);
}

export function sitemapPages(signal?: AbortSignal): Promise<{ siteUrl: string; paths: string[] }> {
  return call({ action: 'site.pages' }, signal);
}
