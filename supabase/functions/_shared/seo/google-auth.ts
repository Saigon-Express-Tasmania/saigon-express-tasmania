/**
 * Sign-in to Google APIs with a service account key (no browser, no extra package). Used for Google
 * Ads and Search Console: add the service account's email as a user in both.
 *
 * Signs the token request with WebCrypto, so it runs in Deno (admin-seo) and Node (seo-keywords).
 */

export const ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
export const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

const TOKEN_URL = "https://oauth2.googleapis.com/token";

export type ServiceAccount = {
  type: "service_account";
  client_email: string;
  private_key: string;
  private_key_id?: string;
};

const tokens = new Map<string, { token: string; expires: number }>();
const signingKeys = new Map<string, Promise<CryptoKey>>();

/**
 * Reads a service account JSON key. The error never quotes the text, which holds the private key.
 */
export function parseServiceAccount(text: string): ServiceAccount {
  let account: Record<string, unknown>;
  try {
    account = JSON.parse(text);
  } catch {
    throw new Error("The Google service account key is not readable JSON.");
  }
  if (
    !account ||
    account.type !== "service_account" ||
    typeof account.client_email !== "string" ||
    typeof account.private_key !== "string"
  ) {
    throw new Error("The Google key is not a service account key (type, client_email and private_key are needed).");
  }
  return account as unknown as ServiceAccount;
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

const textBytes = (text: string) => new TextEncoder().encode(text);

function signingKey(pem: string): Promise<CryptoKey> {
  let key = signingKeys.get(pem);
  if (!key) {
    const body = pem.replace(/-----(BEGIN|END) PRIVATE KEY-----/g, "").replace(/\s+/g, "");
    const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    key = crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    signingKeys.set(pem, key);
  }
  return key;
}

/** An access token for one scope, reused until shortly before it expires. */
export async function accessToken(account: ServiceAccount, scope: string): Promise<string> {
  const cacheKey = `${account.client_email} ${scope}`;
  const cached = tokens.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.token;

  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: "RS256", typ: "JWT", ...(account.private_key_id ? { kid: account.private_key_id } : {}) },
    { iss: account.client_email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 },
  ]
    .map((part) => base64url(textBytes(JSON.stringify(part))))
    .join(".");
  const signature = new Uint8Array(
    await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await signingKey(account.private_key), textBytes(unsigned)),
  );

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${base64url(signature)}`,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok || typeof body.access_token !== "string") {
    throw new Error(
      `Google sign-in failed (${response.status}): ${String(body.error_description ?? body.error ?? "no details")}`,
    );
  }
  const expiresIn = Number(body.expires_in) || 3600;
  tokens.set(cacheKey, { token: body.access_token, expires: Date.now() + (expiresIn - 120) * 1000 });
  return body.access_token;
}

/** A JSON request to a Google API. Errors carry Google's own message. */
export async function googleRequest(
  account: ServiceAccount,
  scope: string,
  url: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<Record<string, unknown>> {
  const { body, headers = {} } = options;
  const response = await fetch(url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: `Bearer ${await accessToken(account, scope)}`,
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(60_000),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown> & {
    error?: { message?: string; details?: Array<{ errors?: Array<{ message?: string }> }> };
  };
  if (!response.ok) {
    // Google Ads puts the useful part (for example "not approved for this API") in the details.
    const details = (data.error?.details ?? []).flatMap((d) => d.errors ?? []).map((e) => e.message);
    const message = [...new Set([data.error?.message, ...details].filter(Boolean))].join(" ");
    throw new Error(`Google API ${response.status}: ${message || response.statusText}`);
  }
  return data;
}
