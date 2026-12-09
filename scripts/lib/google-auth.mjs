/**
 * Sign-in to Google APIs with a service account key file (no browser, no extra package).
 * Used for Google Ads and Search Console: add the service account's email as a user in both.
 */

import fs from "node:fs";
import path from "node:path";
import { createSign } from "node:crypto";

export const ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
export const SEARCH_CONSOLE_SCOPE = "https://www.googleapis.com/auth/webmasters.readonly";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const tokens = new Map();

const base64url = (value) => Buffer.from(value).toString("base64url");

/** Reads the key file named in GOOGLE_SERVICE_ACCOUNT_FILE. Returns null when the variable is not set. */
export function readServiceAccount(env = process.env, root = process.cwd()) {
  const file = env.GOOGLE_SERVICE_ACCOUNT_FILE;
  if (!file) return null;
  let account;
  try {
    account = JSON.parse(fs.readFileSync(path.resolve(root, file), "utf8"));
  } catch (error) {
    // JSON.parse quotes the text it failed on, which here could be the private key.
    throw new Error(
      `GOOGLE_SERVICE_ACCOUNT_FILE: ${error.code === "ENOENT" ? "file not found" : "not a readable JSON key file"}.`,
    );
  }
  if (account.type !== "service_account" || !account.client_email || !account.private_key) {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_FILE is not a service account key file.");
  }
  return account;
}

/** An access token for one scope, reused until shortly before it expires. */
export async function accessToken(account, scope) {
  const cacheKey = `${account.client_email} ${scope}`;
  const cached = tokens.get(cacheKey);
  if (cached && cached.expires > Date.now()) return cached.token;

  const now = Math.floor(Date.now() / 1000);
  const unsigned = [
    { alg: "RS256", typ: "JWT", kid: account.private_key_id },
    { iss: account.client_email, scope, aud: TOKEN_URL, iat: now, exp: now + 3600 },
  ]
    .map((part) => base64url(JSON.stringify(part)))
    .join(".");
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url");

  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: `${unsigned}.${signature}`,
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body.access_token) {
    throw new Error(`Google sign-in failed (${response.status}): ${body.error_description ?? body.error ?? "no details"}`);
  }
  tokens.set(cacheKey, { token: body.access_token, expires: Date.now() + (body.expires_in - 120) * 1000 });
  return body.access_token;
}

/** A JSON request to a Google API. Errors carry Google's own message. */
export async function googleRequest(account, scope, url, { body, headers = {} } = {}) {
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
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Google Ads puts the useful part (for example "not approved for this API") in the details.
    const details = (data.error?.details ?? []).flatMap((d) => d.errors ?? []).map((e) => e.message);
    const message = [...new Set([data.error?.message, ...details].filter(Boolean))].join(" ");
    throw new Error(`Google API ${response.status}: ${message || response.statusText}`);
  }
  return data;
}
