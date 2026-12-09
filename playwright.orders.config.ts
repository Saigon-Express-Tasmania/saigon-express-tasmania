import { defineConfig } from "@playwright/test";
import base from "./playwright.config";

/**
 * Tests that place real test-mode orders through the deployed Edge Functions
 * (e2e/orders). Kept apart from `npm run test:e2e` so the link crawler never
 * places orders. Run with `npm run test:e2e:orders`.
 */
export default defineConfig({
  ...base,
  testDir: "./e2e/orders",
  testIgnore: [],
  retries: 0,
  use: {
    ...base.use,
    trace: "retain-on-failure",
  },
});
