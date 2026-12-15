#!/usr/bin/env node
/**
 * Sends the keys the `automation` Edge Function needs from this computer's env files to the linked
 * Supabase project, as Edge Function secrets. Prints their names only, never a value.
 *
 *   npm run automation:secrets                  # send them
 *   npm run automation:secrets -- --dry-run     # only list what would be sent
 *   npm run automation:secrets -- --check       # only say which of them Supabase has
 *
 * Without them the automation still works: it skips the photo libraries that need a key or R2, and
 * a new post can take up to an hour to show on the website. Run it again after changing a key.
 * The Anthropic key is not sent: the function reads the one saved on the admin's Settings page.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const readEnv = (...files) =>
  Object.assign(
    {},
    // The first file wins, as in Next and Vite (.env.local over .env).
    ...files
      .map((file) => path.join(root, file))
      .filter((file) => fs.existsSync(file))
      .map((file) => parseEnv(fs.readFileSync(file, "utf8")))
      .reverse(),
  );
const site = readEnv(".env.local", ".env");
const admin = readEnv("admin/.env.local", "admin/.env");

/** Secret name -> its value here, and where it comes from. */
const SECRETS = [
  ["R2_ACCOUNT_ID", admin.VITE_R2_ACCOUNT_ID, "admin VITE_R2_ACCOUNT_ID"],
  ["R2_ACCESS_KEY_ID", admin.VITE_R2_ACCESS_KEY_ID, "admin VITE_R2_ACCESS_KEY_ID"],
  ["R2_SECRET_ACCESS_KEY", admin.VITE_R2_SECRET_ACCESS_KEY, "admin VITE_R2_SECRET_ACCESS_KEY"],
  ["R2_BUCKET", admin.VITE_R2_BUCKET, "admin VITE_R2_BUCKET"],
  ["R2_PUBLIC_URL", admin.VITE_R2_PUBLIC_URL, "admin VITE_R2_PUBLIC_URL"],
  // The live site's token: the one in .env.local is for the site on this computer.
  ["CACHE_REVALIDATE_SECRET", admin.VITE_CACHE_REVALIDATE_SECRET, "admin VITE_CACHE_REVALIDATE_SECRET"],
  ["PEXELS_API_KEY", site.PEXELS_API_KEY, "PEXELS_API_KEY"],
  ["UNSPLASH_ACCESS_KEY", site.UNSPLASH_ACCESS_KEY, "UNSPLASH_ACCESS_KEY"],
  ["UNSPLASH_APP_NAME", site.UNSPLASH_APP_NAME, "UNSPLASH_APP_NAME"],
  ["PIXABAY_API_KEY", site.PIXABAY_API_KEY, "PIXABAY_API_KEY"],
];

const found = SECRETS.filter(([, value]) => value?.trim());

/** Runs the Supabase CLI against the linked project. */
const supabase = (args, stdio) =>
  spawnSync("npx", ["--yes", "supabase@latest", ...args], {
    cwd: root,
    stdio,
    shell: true,
    encoding: "utf8",
    // Its own npm cache: npx can fail with EEXIST in the shared one on Windows.
    env: { ...process.env, npm_config_cache: process.env.npm_config_cache ?? path.join(os.tmpdir(), "automation-npm-cache") },
  });

/** Asks Supabase which of the keys it has, rather than trusting that sending them worked. */
function check() {
  const { stdout } = supabase(["secrets", "list", "--output-format", "json"], ["ignore", "pipe", "inherit"]);
  let names;
  try {
    const answer = JSON.parse(stdout.slice(stdout.indexOf("{")));
    names = new Set(answer.secrets.map((secret) => secret.name));
  } catch {
    console.error("\nSupabase's list of secrets could not be read, so this is not checked.");
    return false;
  }
  const missing = found.map(([name]) => name).filter((name) => !names.has(name));
  if (missing.length) console.error(`\nNOT on Supabase yet: ${missing.join(", ")}`);
  else console.log(`\nChecked: Supabase has all ${found.length} keys.`);
  return !missing.length;
}

if (process.argv.includes("--check")) process.exit(check() ? 0 : 1);

console.log("Edge Function secrets for the automation:");
for (const [name, value, from] of SECRETS) console.log(`  ${value?.trim() ? "send" : "skip"}  ${name}  (${from}${value?.trim() ? "" : " is not set"})`);

if (!found.length) {
  console.error("\nNothing to send: no keys in .env.local or admin/.env.local.");
  process.exit(1);
}
if (process.argv.includes("--dry-run")) {
  console.log("\nDry run: nothing was sent.");
  process.exit(0);
}

// The values go through a temporary file, not the command line, where other programs could read them.
const folder = fs.mkdtempSync(path.join(os.tmpdir(), "automation-secrets-"));
try {
  const file = path.join(folder, "secrets.env");
  const quoted = (value) => {
    if (/['\r\n]/.test(value)) throw new Error("A key contains a quote or a line break: check the env files.");
    return `'${value}'`;
  };
  fs.writeFileSync(file, found.map(([name, value]) => `${name}=${quoted(value.trim())}`).join("\n") + "\n", { mode: 0o600 });
  const result = supabase(["secrets", "set", "--env-file", `"${file}"`], "inherit");
  if (result.status !== 0) {
    console.error(
      "\nThe secrets were not sent; see the CLI error above. If it is a login or link problem:\n" +
        "  npx supabase@latest login\n" +
        "  npx supabase@latest link --project-ref <project-ref>\n",
    );
    process.exitCode = result.status ?? 1;
  } else if (!check()) {
    process.exitCode = 1;
  }
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}
