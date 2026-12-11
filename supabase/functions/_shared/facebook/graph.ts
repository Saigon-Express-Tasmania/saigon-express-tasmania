/**
 * A thin Graph API client: sends requests, maps Meta's errors to plain sentences, hides tokens.
 * A port of fbposter/src/fbposter/core/graph.py and auth.py. Keep the two in step.
 *
 * The token always travels in the Authorization header, never in a URL, and Meta's own `next`
 * links are never followed as they are, because they contain it. Writes are never retried: a
 * repeat could post twice. An unclear answer to a write is an "unknown" outcome.
 */

export const GRAPH_BASE_URL = "https://graph.facebook.com";
export const DEFAULT_GRAPH_VERSION = "v26.0";
export const REQUIRED_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_posts"] as const;
// Counts only: no names or comment texts.
export const ENGAGEMENT = "shares,reactions.limit(0).summary(total_count),comments.limit(0).summary(total_count)";

const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 90_000;
export const REDACTED = "[hidden]";

const SECRET_PATTERNS: Array<[RegExp, (match: string, prefix: string) => string]> = [
  [
    /((?:access_token|input_token|fb_exchange_token|client_secret|appsecret_proof)["']?\s*[=:]\s*["']?)[^\s&"',}]+/gi,
    (_match, prefix) => `${prefix}${REDACTED}`,
  ],
  [/(Bearer\s+)[^\s"',}]+/gi, (_match, prefix) => `${prefix}${REDACTED}`],
  // Facebook tokens start with EAA; app tokens are "<app id>|<secret>".
  [/()\bEAA[0-9A-Za-z_-]{12,}/g, (_match, prefix) => `${prefix}${REDACTED}`],
  [/()\b[0-9]{6,}\|[0-9A-Za-z_-]{12,}/g, (_match, prefix) => `${prefix}${REDACTED}`],
];

/** Removes tokens from text, or from every string inside an object or array. */
export function redact(value: unknown, ...secrets: string[]): unknown {
  if (Array.isArray(value)) return value.map((item) => redact(item, ...secrets));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redact(item, ...secrets)]));
  }
  if (typeof value !== "string") return value;
  let text = value;
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join(REDACTED);
  }
  for (const [pattern, replace] of SECRET_PATTERNS) {
    text = text.replace(pattern, replace as (substring: string, ...args: string[]) => string);
  }
  return text;
}

export type GraphErrorKind = "graph" | "network" | "unknown";

export class GraphError extends Error {
  constructor(
    message: string,
    readonly kind: GraphErrorKind = "graph",
    readonly details: { code?: number | null; subcode?: number | null; httpStatus?: number | null; raw?: unknown } = {},
  ) {
    super(message);
  }
  get code(): number | null {
    return this.details.code ?? null;
  }
}

const TOKEN_SUBCODES: Record<number, string> = {
  458: "the app was removed from your Facebook account",
  459: "Facebook wants you to log in and confirm your account first",
  460: "the Facebook password was changed",
  463: "it has expired",
  464: "the Facebook account is not confirmed",
  467: "it is no longer valid",
  492: "the person who created it no longer has a role on the Page",
};

export type GraphAction = "publish" | "delete" | "read" | "accounts";

const PERMISSION_FOR: Record<GraphAction, string> = {
  publish: "pages_manage_posts",
  delete: "pages_manage_posts",
  read: "pages_read_engagement",
  accounts: "pages_show_list",
};

const USE_TOKEN = "paste it under Settings → Facebook Page.";

export function missingPermission(names: string[]): string {
  return `The token is missing a permission: ${names.join(", ")}. Add it to the use case in your ` +
    `Meta app's dashboard, create a new user token with it ticked, then ${USE_TOKEN}`;
}

/** A plain sentence for a Meta error code. */
export function explainError(code: number | null, subcode: number | null, metaMessage: string, action: GraphAction): string {
  if (code === 190) {
    const reason = TOKEN_SUBCODES[subcode ?? 0] ?? "it is invalid or has expired";
    return `Facebook rejected the access token: ${reason}. Create a new user token in the Graph API Explorer, then ${USE_TOKEN}`;
  }
  const named = [...new Set(metaMessage.match(/\bpages_[a-z_]+\b/g) ?? [])];
  // Code 100 is mostly a bad value, but Meta also uses it when reading a Page is not allowed.
  if (code === 10 || (code !== null && code >= 200 && code <= 299) || (code === 100 && named.length)) {
    const names = named.length ? named : [PERMISSION_FOR[action] ?? "pages_manage_posts"];
    return `${missingPermission(names)} Also check that you have full access to the Page.`;
  }
  if (code === 368) {
    return "Facebook has temporarily blocked this action because it looked like spam or broke a policy. " +
      "Wait before trying again, and check the Page's Support Inbox.";
  }
  if (code === 100) return `Facebook rejected a value in the request: ${metaMessage}`;
  if (code !== null && [4, 17, 32, 613].includes(code)) return "Too many requests to Facebook. Wait a while, then try again.";
  if (code === 506) return "Facebook refused a duplicate: this is identical to the Page's last post.";
  if (code === 324) return "Facebook could not read the image. Check that its address is public.";
  return `Facebook returned an error: ${metaMessage}`;
}

/** Stops anything else from becoming part of a DELETE address. */
export function requirePostId(postId: string): void {
  if (!/^[0-9]+(_[0-9]+)?$/.test(postId)) {
    throw new GraphError(`Not a valid post ID: ${postId}. It looks like 1234567890_987654321.`);
  }
}

export function postPermalink(postId: string): string {
  return `https://www.facebook.com/${postId}`;
}

function asInt(value: unknown): number | null {
  const number = typeof value === "number" ? value : typeof value === "string" && value.trim() ? Number(value) : NaN;
  return Number.isInteger(number) ? number : null;
}

export type GraphCall = { method: "POST"; path: string; data: Record<string, string> };

export type TokenInfo = {
  available: boolean;
  isPage?: boolean;
  expiresAt?: string | null;
  neverExpires?: boolean;
  dataAccessExpiresAt?: string | null;
  scopes?: string[];
  missingScopes?: string[];
};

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

export type OldPost = {
  id: string;
  message: string;
  created_time: string | null;
  permalink: string;
  reactions: number;
  comments: number;
  shares: number;
  photos: string[];
};

type Fetch = typeof fetch;

export class GraphClient {
  private readonly secrets: string[];

  constructor(
    private readonly token: string | null,
    readonly version: string,
    secrets: string[] = [],
    private readonly fetcher: Fetch = fetch,
  ) {
    this.secrets = [token ?? "", ...secrets].filter(Boolean);
  }

  // Reading

  async me(): Promise<{ id: string; name: string }> {
    const data = await this.get("me", { fields: "id,name" });
    return { id: String(data.id ?? ""), name: String(data.name ?? "") };
  }

  /** Kind, expiry and permissions of any token. Throws if it is not valid. */
  async debugToken(token: string): Promise<TokenInfo> {
    const body = await this.get("debug_token", { input_token: token });
    const data = (body.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>;
    if (!data.is_valid) {
      const error = data.error && typeof data.error === "object" ? (data.error as Record<string, unknown>) : {};
      const subcode = asInt(error.subcode);
      throw new GraphError(explainError(190, subcode, "", "read"), "graph", { code: 190, subcode, raw: this.clean(error) });
    }
    const scopes = Array.isArray(data.scopes) ? data.scopes.map(String) : [];
    const expiresAt = asInt(data.expires_at);
    return {
      available: true,
      // `profile_id` is the documented sign of a Page token. Meta also sends `type`.
      isPage: data.type === "PAGE" || Boolean(data.profile_id),
      expiresAt: expiresAt ? new Date(expiresAt * 1000).toISOString() : null,
      neverExpires: expiresAt === 0,
      dataAccessExpiresAt: asInt(data.data_access_expires_at)
        ? new Date(asInt(data.data_access_expires_at)! * 1000).toISOString()
        : null,
      scopes,
      missingScopes: REQUIRED_SCOPES.filter((scope) => !scopes.includes(scope)),
    };
  }

  /** This client's own token, when Meta allows it to look itself up. */
  async tokenInfo(): Promise<TokenInfo> {
    if (!this.token) return { available: false };
    try {
      return await this.debugToken(this.token);
    } catch {
      return { available: false };
    }
  }

  async posts(pageId: string, options: { scheduled?: boolean; limit?: number } = {}): Promise<PagePost[]> {
    const edge = options.scheduled ? "scheduled_posts" : "published_posts";
    let fields = "id,message,created_time,permalink_url";
    fields += options.scheduled ? ",scheduled_publish_time" : `,${ENGAGEMENT}`;
    const body = await this.get(`${pageId}/${edge}`, { fields, limit: String(options.limit ?? 25) });
    // body.paging is ignored on purpose: its links contain the token.
    return ((body.data as Record<string, unknown>[] | undefined) ?? []).map(pagePost);
  }

  /** Every post Meta returns since `since`, newest first, each with the addresses of its photos. */
  async oldPosts(pageId: string, options: { since?: Date; pageSize?: number; maxPages?: number } = {}) {
    const fields = `id,message,created_time,permalink_url,status_type,${ENGAGEMENT},` +
      "attachments{media_type,media,target,subattachments{media_type,type,media,target}}";
    let pageSize = options.pageSize ?? 50;
    let cursor: Record<string, string> = {};
    const found: Array<{ post: OldPost; photos: Record<string, string> }> = [];
    for (let page = 0; page < (options.maxPages ?? 40); page++) {
      const params: Record<string, string> = { fields, limit: String(pageSize), ...cursor };
      if (options.since) params.since = String(Math.floor(options.since.getTime() / 1000));
      let body: Record<string, unknown>;
      try {
        body = await this.get(`${pageId}/published_posts`, params);
      } catch (err) {
        // Code 1 is also how Meta says that the answer would be too long.
        if (err instanceof GraphError && err.code === 1 && pageSize > 10) {
          pageSize = Math.floor(pageSize / 2);
          page--;
          continue;
        }
        throw err;
      }
      for (const item of (body.data as Record<string, unknown>[] | undefined) ?? []) {
        const photos = photosOf(item);
        const post = pagePost(item);
        found.push({
          post: {
            id: post.id,
            message: post.message,
            created_time: post.createdTime,
            permalink: post.permalink,
            reactions: post.reactions ?? 0,
            comments: post.comments ?? 0,
            shares: post.shares ?? 0,
            photos: Object.keys(photos),
          },
          photos,
        });
      }
      const following = nextCursor(body.paging);
      if (!following || JSON.stringify(following) === JSON.stringify(cursor)) break;
      cursor = following;
    }
    return found;
  }

  /** The address of a Page photo's largest version. */
  async photoSource(photoId: string): Promise<string | null> {
    if (!/^[0-9]+$/.test(photoId)) throw new GraphError(`Not a valid photo ID: ${photoId}`);
    const body = await this.get(photoId, { fields: "images" });
    const images = Array.isArray(body.images) ? (body.images as Array<Record<string, unknown>>) : [];
    const largest = images
      .filter((image) => typeof image.source === "string")
      .sort((a, b) => Number(b.width ?? 0) - Number(a.width ?? 0))[0];
    return largest ? String(largest.source) : null;
  }

  // Writing

  /** Sends one write request. Never retried, because a repeat could post twice. */
  execute(call: GraphCall): Promise<Record<string, unknown>> {
    return this.send("POST", call.path, "publish", { form: call.data });
  }

  async delete(postId: string): Promise<void> {
    requirePostId(postId);
    const body = await this.send("DELETE", postId, "delete");
    if (body.success !== true) {
      throw new GraphError("Facebook did not confirm the deletion. Check the Page.", "unknown", { raw: this.clean(body) });
    }
  }

  // Transport

  get(path: string, params: Record<string, string>, action: GraphAction = "read"): Promise<Record<string, unknown>> {
    return this.send("GET", path, action, { params });
  }

  private async send(
    method: "GET" | "POST" | "DELETE",
    path: string,
    action: GraphAction,
    options: { params?: Record<string, string>; form?: Record<string, string> } = {},
  ): Promise<Record<string, unknown>> {
    const writing = method !== "GET";
    const url = new URL(`${GRAPH_BASE_URL}/${this.version}/${path}`);
    for (const [key, value] of Object.entries(options.params ?? {})) url.searchParams.set(key, value);
    const headers: Record<string, string> = {};
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    let body: string | undefined;
    if (options.form) {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      body = new URLSearchParams(options.form).toString();
    }

    let response: Response;
    try {
      response = await this.fetcher(url, {
        method,
        headers,
        body,
        redirect: "error",
        signal: AbortSignal.timeout(writing ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS),
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : "Error";
      if (writing) {
        throw new GraphError(`The connection to Facebook failed before it answered (${name}).`, "unknown");
      }
      throw new GraphError(`Could not reach Facebook (${name}). Try again.`, "network");
    }

    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    const record = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
    if (response.ok && record && !("error" in record)) return record;
    throw this.error(response.status, record, action, writing);
  }

  private error(status: number, body: Record<string, unknown> | null, action: GraphAction, writing: boolean): GraphError {
    const raw = body?.error;
    if (!raw || typeof raw !== "object") {
      // A clear 4xx means the request was refused. Anything else leaves a write in doubt.
      const unclear = writing && !(status >= 400 && status < 500);
      return new GraphError(`Facebook sent an answer this app cannot read (HTTP ${status}).`, unclear ? "unknown" : "graph", {
        httpStatus: status,
      });
    }
    const cleaned = this.clean(raw) as Record<string, unknown>;
    const code = asInt(cleaned.code);
    const subcode = asInt(cleaned.error_subcode);
    const metaMessage = String(cleaned.error_user_msg || cleaned.message || "no details given");
    // Codes 1 and 2 are "unknown error" and "service unavailable".
    const unclear = writing && (status >= 500 || code === 1 || code === 2);
    return new GraphError(explainError(code, subcode, metaMessage, action), unclear ? "unknown" : "graph", {
      code,
      subcode,
      httpStatus: status,
      raw: cleaned,
    });
  }

  clean(value: unknown): unknown {
    return redact(value, ...this.secrets);
  }
}

function total(item: Record<string, unknown>, key: string): number {
  const summary = (item[key] as { summary?: { total_count?: unknown } } | undefined)?.summary;
  return count(summary?.total_count);
}

function count(value: unknown): number {
  const raw = value && typeof value === "object" ? (value as { count?: unknown }).count : value;
  return typeof raw === "number" && Number.isInteger(raw) ? raw : 0;
}

/** Meta uses both unix seconds and ISO text such as 2026-12-07T01:02:03+0000. */
export function parseGraphTime(value: unknown): string | null {
  if (typeof value === "number" || (typeof value === "string" && /^\d+$/.test(value))) {
    const seconds = Number(value);
    return seconds ? new Date(seconds * 1000).toISOString() : null;
  }
  if (typeof value === "string") {
    const iso = value.replace(/([+-]\d\d)(\d\d)$/, "$1:$2");
    const date = new Date(iso);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  }
  return null;
}

export function pagePost(item: Record<string, unknown>): PagePost {
  const id = String(item.id);
  const counted = ["reactions", "comments", "shares"].some((key) => key in item);
  return {
    id,
    message: typeof item.message === "string" ? item.message : "",
    createdTime: parseGraphTime(item.created_time),
    scheduledTime: parseGraphTime(item.scheduled_publish_time),
    permalink: typeof item.permalink_url === "string" && item.permalink_url ? item.permalink_url : postPermalink(id),
    reactions: counted ? total(item, "reactions") : null,
    comments: counted ? total(item, "comments") : null,
    shares: counted ? count(item.shares) : null,
  };
}

function dataOf(item: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = item[key] as { data?: unknown } | undefined;
  return Array.isArray(value?.data) ? (value.data as Record<string, unknown>[]) : [];
}

/** Photo ID → address of its largest version, for the Page's own photos. */
export function photosOf(item: Record<string, unknown>): Record<string, string> {
  // A shared post or link shows somebody else's picture.
  if (item.status_type === "shared_story") return {};
  const photos: Record<string, string> = {};
  for (const attachment of dataOf(item, "attachments")) {
    for (const part of [attachment, ...dataOf(attachment, "subattachments")]) {
      if (part.media_type !== "photo" && part.type !== "photo") continue;
      const photoId = String((part.target as { id?: unknown } | undefined)?.id ?? "");
      const source = ((part.media as { image?: { src?: unknown } } | undefined)?.image)?.src;
      if (/^[0-9]+$/.test(photoId) && typeof source === "string") photos[photoId] = source;
    }
  }
  return photos;
}

/** Where the next page starts, from Meta's `next` link but without its token. */
export function nextCursor(paging: unknown): Record<string, string> | null {
  const link = paging && typeof paging === "object" ? (paging as { next?: unknown }).next : null;
  if (typeof link !== "string") return null;
  let query: URLSearchParams;
  try {
    query = new URL(link).searchParams;
  } catch {
    return null;
  }
  const wanted = ["after", "until", "__paging_token"];
  const cursor = Object.fromEntries([...query.entries()].filter(([key]) => wanted.includes(key)));
  return Object.keys(cursor).length ? cursor : null;
}

// ---------------------------------------------------------------------------
// The Meta app: from a user token to a Page token that does not expire (auth.py)
// ---------------------------------------------------------------------------

export type PageAccount = { id: string; name: string; token: string; canPost: boolean };

function noPages(info: TokenInfo): string {
  let message = "Facebook returned no Pages for this token. If you made it with your own login, create a new one " +
    "and tick your Page when Facebook asks which ones to share. If it is a system user's, assign the Page to " +
    "the system user itself: having it in the business portfolio is not enough.";
  if (!(info.scopes ?? []).includes("business_management")) {
    message += " The token also does not have the business_management permission. A system user needs it, and " +
      "you may need it too if you reach the Page through a business portfolio.";
  }
  return message;
}

export class MetaApp {
  constructor(
    readonly id: string,
    private readonly secret: string,
    readonly version: string,
    private readonly fetcher: Fetch = fetch,
  ) {}

  /** Kind, expiry and permissions of a token, asked with the app token. Throws if it is not valid. */
  async inspect(token: string): Promise<TokenInfo> {
    const client = new GraphClient(`${this.id}|${this.secret}`, this.version, [this.secret, token], this.fetcher);
    try {
      return await client.debugToken(token);
    } catch (err) {
      if (err instanceof GraphError) {
        // With an HTTP status, the app was refused. Without one, the token is invalid.
        if (err.details.httpStatus && (err.code === 101 || err.code === 190)) {
          throw new GraphError(
            "Facebook did not accept the App ID and App Secret. Copy both again from your app's dashboard, under App settings → Basic.",
            "graph",
            err.details,
          );
        }
        if (err.code === 100) {
          throw new GraphError(
            `${err.message} If the token was made with another app, choose this app in the Graph API Explorer and create a new one.`,
            "graph",
            err.details,
          );
        }
      }
      throw err;
    }
  }

  /** Swaps a short-lived token for a long-lived one. For a user token that is about 60 days. */
  async exchange(token: string): Promise<string> {
    const client = new GraphClient(null, this.version, [this.secret, token], this.fetcher);
    // Meta documents this call as a GET with the secret in the query string.
    const body = await client.get("oauth/access_token", {
      grant_type: "fb_exchange_token",
      client_id: this.id,
      client_secret: this.secret,
      fb_exchange_token: token,
    });
    if (typeof body.access_token !== "string" || !body.access_token) {
      throw new GraphError("Facebook did not return a long-lived token.");
    }
    return body.access_token;
  }

  /** The Pages a token can manage, each with a Page token that does not expire. */
  async pages(token: string): Promise<PageAccount[]> {
    const info = await this.inspect(token);
    if (info.missingScopes?.length) throw new GraphError(missingPermission(info.missingScopes));
    if (info.isPage) return [await this.lastingPage(token, info)];
    // A Page token only has no expiry date if the user token it comes from is long-lived.
    const userToken = info.neverExpires ? token : await this.exchange(token);
    const pages = await listPages(userToken, this.version, this.fetcher);
    if (!pages.length) throw new GraphError(noPages(info));
    return pages;
  }

  private async lastingPage(token: string, info: TokenInfo): Promise<PageAccount> {
    let lasting = token;
    if (!info.neverExpires) {
      let ok = false;
      try {
        lasting = await this.exchange(token);
        ok = Boolean((await this.inspect(lasting)).neverExpires);
      } catch {
        ok = false;
      }
      if (!ok) {
        throw new GraphError(
          "This is a short-lived Page token, and Facebook did not extend it. Choose a user token in the Graph API Explorer instead, and paste that one.",
        );
      }
    }
    const page = await new GraphClient(lasting, this.version, [], this.fetcher).me();
    return { id: page.id, name: page.name, token: lasting, canPost: true };
  }
}

/** Every Page this user token can manage, with a Page token for each. */
export async function listPages(userToken: string, version: string, fetcher: Fetch = fetch): Promise<PageAccount[]> {
  const client = new GraphClient(userToken, version, [], fetcher);
  const pages: PageAccount[] = [];
  let params: Record<string, string> = { fields: "id,name,access_token,tasks", limit: "100" };
  for (let round = 0; round < 20; round++) {
    const body = await client.get("me/accounts", params, "accounts");
    for (const item of (body.data as Record<string, unknown>[] | undefined) ?? []) {
      if (!item.access_token) continue;
      const tasks = Array.isArray(item.tasks) ? item.tasks.map(String) : null;
      pages.push({
        id: String(item.id),
        name: String(item.name ?? ""),
        token: String(item.access_token),
        // Older answers leave `tasks` out, which is not a refusal.
        canPost: tasks === null || tasks.includes("CREATE_CONTENT"),
      });
    }
    const paging = (body.paging ?? {}) as { next?: unknown; cursors?: { after?: unknown } };
    const after = paging.cursors?.after;
    // Follow the cursor, not the `next` link: that link contains the token.
    if (!paging.next || typeof after !== "string" || !after || after === params.after) break;
    params = { ...params, after };
  }
  return pages;
}

/** The Page with this ID. Without an ID, the only Page there is. */
export function pickPage(pages: PageAccount[], pageId: string): PageAccount {
  const found = pages.filter((page) => !pageId || page.id === pageId);
  if (found.length === 1) return found[0];
  const names = pages.map((page) => `${page.name} (${page.id})`).join(", ");
  if (found.length) throw new GraphError(`The token is for several Pages. Fill in the Page ID of one: ${names}.`);
  throw new GraphError(`The token is not for Page ${pageId}. It is for: ${names}.`);
}
