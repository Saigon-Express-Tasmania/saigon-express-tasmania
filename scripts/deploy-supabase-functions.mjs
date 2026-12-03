#!/usr/bin/env node
/**
 * Deploys Supabase Edge Functions to the linked Supabase project.
 *
 * With no arguments, deploys every function declared as `[functions.<name>]`
 * in supabase/config.toml. Pass names to deploy a subset.
 *
 * Prerequisites:
 *   npx supabase@latest login --token sbp_...
 *   npx supabase@latest link --project-ref <your-project-ref>
 *
 * Stripe secrets (Dashboard → Edge Functions → Secrets):
 *   STRIPE_TEST_SECRET_KEY, STRIPE_LIVE_SECRET_KEY,
 *   STRIPE_TEST_WEBHOOK_KEY, STRIPE_LIVE_WEBHOOK_KEY
 *
 * Usage:
 *   node scripts/deploy-supabase-functions.mjs
 *   node scripts/deploy-supabase-functions.mjs checkout stripe-webhook
 *   npm run supabase:functions:deploy
 *   npm run supabase:functions:deploy -- checkout stripe-webhook
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const configPath = path.join(root, "supabase", "config.toml");
const functionsDir = path.join(root, "supabase", "functions");

function readConfiguredFunctions() {
  const config = fs.readFileSync(configPath, "utf8");
  const names = [];
  for (const match of config.matchAll(/^\[functions\.([A-Za-z0-9_-]+)\]\s*$/gm)) {
    names.push(match[1]);
  }
  return names;
}

const configured = readConfiguredFunctions();
const requested = process.argv.slice(2);
const functions = requested.length > 0 ? requested : configured;

if (functions.length === 0) {
  console.error(`No functions found in ${configPath}.`);
  process.exit(1);
}

const missing = functions.filter(
  (name) => !fs.existsSync(path.join(functionsDir, name, "index.ts")),
);
if (missing.length > 0) {
  console.error(
    `No supabase/functions/<name>/index.ts for: ${missing.join(", ")}\n` +
      `Configured functions: ${configured.join(", ")}`,
  );
  process.exit(1);
}

const result = spawnSync(
  "npx",
  ["supabase@latest", "functions", "deploy", ...functions],
  { cwd: root, stdio: "inherit", shell: true },
);

if (result.status !== 0) {
  process.exit(result.status ?? 1);
}

console.log("\nEdge functions deployed:", functions.join(", "));
