/**
 * The Facebook Page: connect, publish, schedule, delete. Only the Facebook posts page and the
 * Settings card use this, after a person clicks. The AI assistant never imports it.
 */
import { callFunction } from './call';

export type TokenInfo = {
  available: boolean;
  isPage?: boolean;
  expiresAt?: string | null;
  neverExpires?: boolean;
  dataAccessExpiresAt?: string | null;
  scopes?: string[];
  missingScopes?: string[];
};

export type PageStatus = {
  connected: boolean;
  page: { id: string; name: string } | null;
  appId: string | null;
  appSecretHint: string | null;
  graphVersion: string;
  graphVersionSaved: boolean;
  token: TokenInfo | null;
  tokenError: string | null;
  connectedAt: string | null;
};

export type PageChoice = { id: string; name: string; canPost: boolean };

const call = <T>(body: Record<string, unknown>, signal?: AbortSignal) => callFunction<T>('facebook-page', body, signal);

export const getPageStatus = () => call<PageStatus>({ action: 'status' });

/** Leave appId/appSecret out to keep the saved ones. With several Pages and no pageId, returns the choice. */
export const connectPage = (params: { appId?: string; appSecret?: string; userToken: string; pageId?: string }) =>
  call<PageStatus | { choose: PageChoice[] }>({ action: 'connect', ...params });

export const disconnectPage = (forgetApp = false) => call<PageStatus>({ action: 'disconnect', forgetApp });

export const setGraphVersion = (version: string | null) => call<PageStatus>({ action: 'set-version', version });

export type PlannedRequest = { method: string; url: string; data: Record<string, string> };

export type PreviewResult = {
  post: { id: string; name: string; status: string; scheduleAt: string | null };
  page: { id: string; name: string } | null;
  graphVersion: string;
  issues: string[];
  requests: PlannedRequest[];
  scheduled: boolean;
  digest: string;
  duplicate: string | null;
};

export const previewPost = (postId: string) => call<PreviewResult>({ action: 'preview', postId });

export type PublishResult =
  | { outcome: 'published' | 'scheduled'; postId: string; fbPostId: string | null; permalink: string | null; warnings: string[] }
  | { outcome: 'failed'; postId: string; error: string }
  | { outcome: 'unknown'; postId: string; error: string };

/** The digest and schedule are the ones the admin reviewed: the function refuses if either changed. */
export const publishPost = (params: { postId: string; digest: string; scheduleAt: string | null; allowDuplicate?: boolean }) =>
  call<PublishResult>({ action: 'publish', ...params });

export type PagePost = {
  id: string;
  message: string;
  createdTime: string | null;
  scheduledTime: string | null;
  permalink: string;
  reactions: number | null;
  comments: number | null;
  shares: number | null;
};

export const listPagePosts = (limit = 25) =>
  call<{ page: { id: string; name: string }; published: PagePost[]; scheduled: PagePost[] }>({ action: 'posts', limit });

export const deletePagePost = (fbPostId: string) => call<{ deleted: string; warnings: string[] }>({ action: 'delete', fbPostId });

export type ArchiveSync = {
  since: string;
  fetched: number;
  added: number;
  photos: Array<{ photoId: string; postId: string; createdTime: string | null; reactions: number }>;
};

export const syncArchive = (full = false) => call<ArchiveSync>({ action: 'sync-archive', full });

export const downloadPagePhoto = (photoId: string) =>
  call<{ photoId: string; contentType: string; data: string }>({ action: 'photo', photoId });
