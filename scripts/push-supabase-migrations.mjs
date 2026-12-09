#!/usr/bin/env node
/**
 * Applies pending SQL migrations to the linked Supabase project.
 *
 * Supabase CLI v3 targets the local database unless `--remote` is passed, so
 * this script always adds it. Extra arguments go straight to `db push`.
 *
 * Prerequisites:
 *   npx supabase@latest login
 *   npx supabase@latest link --project-ref <your-project-ref>
 *
 * Usage:
 *   node scripts/push-supabase-migrations.mjs
 *   npm run supabase:push
 *   npm run supabase:push -- --dry-run      # list what would be applied
 */

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const extraArgs = process.argv.slice(2);
const dryRun = extraArgs.includes("--dry-run");

const result = spawnSync(
  "npx",
  ["supabase@latest", "db", "push", "--remote", ...extraArgs],
  { cwd: root, stdio: "inherit", shell: true },
);

if (result.status !== 0) {
  console.error(
    "\nMigration push failed; see the CLI error above. If it is a login or link problem:\n" +
      "  npx supabase@latest login\n" +
      "  npx supabase@latest link --project-ref <project-ref>\n",
  );
  process.exit(result.status ?? 1);
}

console.log(dryRun ? "\nDry run finished; nothing was applied." : "\nMigrations applied successfully.");
