/**
 * The read-only calls the AI assistant's Facebook scope may make: the website's page list and
 * the trend sources. Nothing here can publish or delete. Publishing lives in page-api.ts,
 * which the scope must never import (a test checks this).
 */
import { callFunction } from './call';

export type SitemapResult = { site: string; paths: string[] };

/** The website's English pages, from its sitemap.xml (read server-side: the browser cannot). */
export function fetchSitemap(signal?: AbortSignal): Promise<SitemapResult> {
  return callFunction<SitemapResult>('facebook-page', { action: 'sitemap' }, signal);
}

export type SourceResult = { status: 'ok' | 'failed' | 'skipped'; count: number; message: string };

export type CollectResult = {
  id: number;
  generated_at: string;
  sources: Record<string, SourceResult>;
  count: number;
};

/** Runs the trend sources set up in Settings → Blog & SEO and saves a snapshot. Costs nothing. */
export function collectTrends(signal?: AbortSignal): Promise<CollectResult> {
  return callFunction<CollectResult>('marketing-trends', { action: 'collect' }, signal);
}
