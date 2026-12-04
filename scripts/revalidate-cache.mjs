#!/usr/bin/env node
/**
 * Clears the public website's data cache, like the admin's "revalidate" button: POST {site}/api/revalidate
 * (src/app/api/revalidate/route.ts) with the cache tags to clear. Tags are marked stale, so the first
 * visit to a page afterwards may still get the old copy while the new one is built; later visits get
 * the fresh data.
 *
 * Usage (run from the repo root):
 *   npm run cache:revalidate                         Every tag, on the live site.
 *   npm run cache:revalidate -- blog-posts menu      Only these tags (CACHE_TAGS keys work too, e.g. blogPosts).
 *   npm run cache:revalidate -- --list               Print the tags and exit.
 *   npm run cache:revalidate -- --local              The dev server at http://localhost:3000.
 *   npm run cache:revalidate -- --site-url https://deploy-preview-12--site.netlify.app
 *
 * Site: --site-url, else --local, else the site_url row in the Supabase settings table (what the admin
 * uses), else NEXT_PUBLIC_SITE_URL.
 *
 * Token (sent as x-revalidate-token; it must equal the site's CACHE_REVALIDATE_SECRET):
 *   - CACHE_REVALIDATE_SECRET set in the shell, if any;
 *   - for localhost: CACHE_REVALIDATE_SECRET from .env.local (what `npm run dev` checks);
 *   - otherwise: VITE_CACHE_REVALIDATE_SECRET from admin/.env.local or admin/.env (what the admin sends),
 *     then CACHE_REVALIDATE_SECRET from .env.production, then from .env.local.
 *
 * Tags come from CACHE_TAGS in src/config/settings.ts, so a tag added there works here without changes.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS_TS = path.join(root, "src/config/settings.ts");
const LOCAL_URL = "http://localhost:3000";

/** KEY=value pairs of one env file (empty values left out); {} when the file is missing. */
function readEnvFile(relativePath) {
  const file = path.join(root, relativePath);
  const values = {};
  if (!fs.existsSync(file)) return values;
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (value !== "") values[key] = value;
  }
  return values;
}

function parseArgs(argv) {
  const flags = {};
  const tags = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith("--")) {
      tags.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split(/=(.*)/s);
    if (inline !== undefined) flags[name] = inline;
    else if (name === "site-url" && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) flags[name] = argv[++i];
    else flags[name] = true;
  }
  return { flags, tags };
}

/** CACHE_TAGS from src/config/settings.ts as { key: tag }. */
function readCacheTags() {
  const source = fs.readFileSync(SETTINGS_TS, "utf8");
  const block = source.match(/export const CACHE_TAGS = \{([\s\S]*?)\}/)?.[1];
  if (!block) throw new Error("CACHE_TAGS not found in src/config/settings.ts");
  return Object.fromEntries([...block.matchAll(/^\s*(\w+):\s*["']([^"']+)["']/gm)].map((m) => [m[1], m[2]]));
}

/** Tag values for the names given (tag values or CACHE_TAGS keys); throws on an unknown name. */
function resolveTags(names, cacheTags) {
  const values = Object.values(cacheTags);
  const unknown = [];
  const tags = names.map((name) => {
    if (values.includes(name)) return name;
    if (cacheTags[name]) return cacheTags[name];
    unknown.push(name);
    return null;
  });
  if (unknown.length) throw new Error(`Unknown cache tag: ${unknown.join(", ")}. Tags: ${values.join(", ")}`);
  return [...new Set(tags)];
}

/** The site_url setting, read with the publishable key (the public site reads settings the same way). */
async function siteUrlSetting(env) {
  const url = env.NEXT_PUBLIC_SUPABASE_URL ?? env.SUPABASE_URL;
  const key = env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  try {
    const { createClient } = await import("@supabase/supabase-js");
    const supabase = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
    const { data, error } = await supabase.from("settings").select("key, value");
    if (error) throw new Error(error.message);
    const row = (data ?? []).find((r) => String(r.key).trim().toLowerCase() === "site_url");
    return row?.value?.trim() || null;
  } catch (error) {
    console.warn(`! Couldn't read site_url from Supabase (${error.message}).`);
    return null;
  }
}

function isLocalhost(siteUrl) {
  const host = new URL(siteUrl).hostname;
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]" || host.endsWith(".localhost");
}

/** The token and where it came from (the name only: the value is never printed). */
function pickToken(siteUrl, files) {
  const candidates = [
    ["CACHE_REVALIDATE_SECRET (shell)", process.env.CACHE_REVALIDATE_SECRET],
    ...(isLocalhost(siteUrl)
      ? [["CACHE_REVALIDATE_SECRET in .env.local", files.local.CACHE_REVALIDATE_SECRET]]
      : [
          ["VITE_CACHE_REVALIDATE_SECRET in admin/.env.local", files.adminLocal.VITE_CACHE_REVALIDATE_SECRET],
          ["VITE_CACHE_REVALIDATE_SECRET in admin/.env", files.admin.VITE_CACHE_REVALIDATE_SECRET],
          ["CACHE_REVALIDATE_SECRET in .env.production", files.production.CACHE_REVALIDATE_SECRET],
          ["CACHE_REVALIDATE_SECRET in .env.local", files.local.CACHE_REVALIDATE_SECRET],
        ]),
  ];
  const found = candidates.find(([, value]) => value);
  return found ? { source: found[0], token: found[1] } : null;
}

async function main() {
  const { flags, tags: tagNames } = parseArgs(process.argv.slice(2));
  if (flags.help) {
    const header = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").match(/\/\*\*([\s\S]*?)\*\//)?.[1] ?? "";
    console.log(header.replace(/^ \* ?/gm, "").trim());
    return;
  }

  const cacheTags = readCacheTags();
  if (flags.list) {
    for (const [key, tag] of Object.entries(cacheTags)) console.log(`${tag.padEnd(24)} (${key})`);
    return;
  }
  const tags = tagNames.length ? resolveTags(tagNames, cacheTags) : [];

  const files = {
    local: readEnvFile(".env.local"),
    base: readEnvFile(".env"),
    production: readEnvFile(".env.production"),
    adminLocal: readEnvFile("admin/.env.local"),
    admin: readEnvFile("admin/.env"),
  };
  const env = { ...files.base, ...files.local, ...process.env };

  let siteUrl = typeof flags["site-url"] === "string" ? flags["site-url"] : flags.local ? LOCAL_URL : null;
  siteUrl ||= (await siteUrlSetting(env)) ?? env.NEXT_PUBLIC_SITE_URL;
  if (!siteUrl) throw new Error("No site URL: pass --site-url, or set site_url in the settings table.");
  siteUrl = siteUrl.replace(/\/+$/, "");
  if (!/^https?:\/\//.test(siteUrl)) throw new Error(`Not an http(s) URL: ${siteUrl}`);

  const picked = pickToken(siteUrl, files);
  if (!picked) {
    throw new Error(
      isLocalhost(siteUrl)
        ? "No token: set CACHE_REVALIDATE_SECRET in .env.local."
        : "No token: set VITE_CACHE_REVALIDATE_SECRET in admin/.env.local (the value the live site has as CACHE_REVALIDATE_SECRET).",
    );
  }

  const endpoint = `${siteUrl}/api/revalidate`;
  console.log(`Clearing ${tags.length ? tags.join(", ") : "every cache tag"} on ${siteUrl} (token: ${picked.source})…`);
  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-revalidate-token": picked.token },
      // An empty tag list makes the route clear every tag.
      body: JSON.stringify(tags.length ? { tags } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch (error) {
    // fetch puts the network error (e.g. ECONNREFUSED) in `cause`, sometimes with an empty message.
    throw new Error(`Couldn't reach ${endpoint}: ${error.cause?.code || error.cause?.message || error.message}`);
  }

  const text = await response.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {
    // Not JSON (an HTML error page, or the route doesn't exist on that deploy).
  }
  if (response.ok && data?.ok) {
    console.log(`Done: ${data.revalidated.join(", ")} marked stale at ${data.revalidatedAt}.`);
    console.log("Each page refreshes on its next visit (that visit may still get the old copy).");
    return;
  }
  if (response.status === 401) {
    throw new Error(`401 Unauthorized: ${picked.source} doesn't match the site's CACHE_REVALIDATE_SECRET.`);
  }
  if (response.status === 400 && data?.invalid) {
    throw new Error(`The site rejected these tags: ${data.invalid.join(", ")} (it allows ${data.allowed.join(", ")}). Is the deploy older than src/config/settings.ts?`);
  }
  throw new Error(`${response.status} ${response.statusText} from ${endpoint}: ${data?.error ?? text.slice(0, 200)}`);
}

main().catch((error) => {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
});
