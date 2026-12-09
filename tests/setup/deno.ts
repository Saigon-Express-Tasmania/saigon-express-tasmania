// The Edge Functions read their secrets with Deno.env.get(). Under Vitest they
// run in Node, so answer from process.env (filled from .env.local by
// vitest.config.ts).
const runtime = globalThis as { Deno?: unknown };

runtime.Deno ??= {
  env: {
    get: (name: string): string | undefined => process.env[name],
  },
};
