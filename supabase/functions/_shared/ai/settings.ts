/**
 * The admin AI assistant's provider settings (public.ai_settings, service role only).
 *
 * API keys are read here and never returned to a browser: callers get a short hint instead.
 * When no key is saved, the Edge Function secrets ANTHROPIC_API_KEY / GEMINI_API_KEY are used.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { DEFAULT_IMAGE_MODEL, type ImageModel, isImageModel } from "./models.ts";

export type AiProvider = "anthropic" | "gemini";

export const KEY_SETTING: Record<AiProvider, string> = {
  anthropic: "anthropic_api_key",
  gemini: "gemini_api_key",
};

const ENV_KEY: Record<AiProvider, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  gemini: "GEMINI_API_KEY",
};

export const IMAGE_MODEL_SETTING = "gemini_image_model";

type SettingRow = { key: string; value: string; updated_at: string | null };

export type AiSettings = Map<string, SettingRow>;

export async function loadAiSettings(service: SupabaseClient): Promise<AiSettings> {
  const { data, error } = await service.from("ai_settings").select("key, value, updated_at");
  if (error) throw new Error(`Failed to load AI settings: ${error.message}`);
  return new Map((data ?? []).map((row) => [row.key as string, row as SettingRow]));
}

export type ProviderKey = { key: string; source: "db" | "env" } | null;

export function providerKey(settings: AiSettings, provider: AiProvider): ProviderKey {
  const saved = settings.get(KEY_SETTING[provider])?.value?.trim();
  if (saved) return { key: saved, source: "db" };
  const env = Deno.env.get(ENV_KEY[provider])?.trim();
  if (env) return { key: env, source: "env" };
  return null;
}

export function requireProviderKey(settings: AiSettings, provider: AiProvider): string {
  const found = providerKey(settings, provider);
  if (!found) {
    const name = provider === "anthropic" ? "Anthropic" : "Gemini";
    throw new Error(`No ${name} API key is set. Add one in Settings → AI assistant.`);
  }
  return found.key;
}

export function imageModel(settings: AiSettings): ImageModel {
  const value = settings.get(IMAGE_MODEL_SETTING)?.value?.trim();
  return isImageModel(value) ? value : DEFAULT_IMAGE_MODEL;
}

/** "…abcd": enough to recognise a key, not enough to use it. */
export function keyHint(key: string): string {
  return key.length > 8 ? `…${key.slice(-4)}` : "…";
}

export type ProviderStatus = {
  set: boolean;
  hint: string | null;
  source: "db" | "env" | null;
  updatedAt: string | null;
};

export function providerStatus(settings: AiSettings, provider: AiProvider): ProviderStatus {
  const found = providerKey(settings, provider);
  return {
    set: Boolean(found),
    hint: found ? keyHint(found.key) : null,
    source: found?.source ?? null,
    updatedAt: found?.source === "db" ? settings.get(KEY_SETTING[provider])?.updated_at ?? null : null,
  };
}
