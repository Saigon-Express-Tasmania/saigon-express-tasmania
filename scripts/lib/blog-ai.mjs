/**
 * The Anthropic client for the blog post generator. The prompts, schemas and calls are shared with the
 * automation Edge Function: supabase/functions/_shared/blog/writer.ts.
 */

import Anthropic from "@anthropic-ai/sdk";

import { createBlogWriter as createSharedWriter } from "../../supabase/functions/_shared/blog/writer.ts";

export { createUsage, DEFAULT_MODEL, estimateCostUsd } from "../../supabase/functions/_shared/blog/writer.ts";

/**
 * @param {{model?: string, brandBrief: string, writingRules?: string, apiKey?: string}} options
 */
export function createBlogWriter({ apiKey, ...options }) {
  if (!apiKey && !process.env.ANTHROPIC_API_KEY && !process.env.ANTHROPIC_AUTH_TOKEN) {
    throw new Error("No Anthropic API key: save one in the admin (Settings → AI assistant) or add ANTHROPIC_API_KEY to .env.local.");
  }
  const client = new Anthropic({ ...(apiKey ? { apiKey } : {}), maxRetries: 3 });
  return createSharedWriter({ client, ...options });
}
