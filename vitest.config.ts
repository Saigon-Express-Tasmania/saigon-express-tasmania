import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));
const fromRoot = (...parts: string[]) => path.join(root, ...parts);

/**
 * Tests that run the website's code and the Edge Functions' code side by side
 * (see tests/README.md). The Edge Functions are written for Deno, so their
 * `npm:` imports are pointed at node_modules or at small stand-ins, and
 * tests/setup/deno.ts gives them a Deno.env that reads process.env.
 */
export default defineConfig(({ mode }) => {
  // Every key from .env and .env.local, not only the VITE_ ones.
  const env = loadEnv(mode, root, "");

  return {
    resolve: {
      alias: [
        { find: /^@\/(.*)$/, replacement: `${fromRoot("src")}/$1` },
        { find: /^next\/cache$/, replacement: fromRoot("tests", "stubs", "next-cache.ts") },
        { find: /^npm:@supabase\/supabase-js@.+$/, replacement: "@supabase/supabase-js" },
        { find: /^npm:stripe@.+$/, replacement: fromRoot("tests", "stubs", "stripe.ts") },
        {
          find: /^npm:@aws-sdk\/client-ses@.+$/,
          replacement: fromRoot("tests", "stubs", "aws-ses.ts"),
        },
      ],
    },
    test: {
      include: ["tests/**/*.test.ts"],
      environment: "node",
      setupFiles: [fromRoot("tests", "setup", "deno.ts")],
      env: {
        ...env,
        SUPABASE_URL: env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "",
      },
      testTimeout: 60_000,
      hookTimeout: 60_000,
      maxConcurrency: 8,
    },
  };
});
