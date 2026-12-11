/**
 * The Facebook Page connection (public.fb_settings, service role only).
 *
 * The Page token and App Secret are read here and never returned to a browser: callers get a
 * short hint instead. Never put them in public.settings, which every website visitor can read.
 */
import type { SupabaseClient } from "npm:@supabase/supabase-js@2.107.0";
import { DEFAULT_GRAPH_VERSION } from "./graph.ts";

export const FB_SETTING_KEYS = ["app_id", "app_secret", "page_id", "page_name", "page_token", "graph_api_version"] as const;
export type FbSettingKey = (typeof FB_SETTING_KEYS)[number];

type Row = { key: string; value: string; updated_at: string | null };

export class FbSettings {
  constructor(private readonly rows: Map<string, Row>) {}

  get(key: FbSettingKey): string {
    return this.rows.get(key)?.value?.trim() ?? "";
  }

  updatedAt(key: FbSettingKey): string | null {
    return this.rows.get(key)?.updated_at ?? null;
  }

  get version(): string {
    const value = this.get("graph_api_version");
    return isGraphVersion(value) ? value : DEFAULT_GRAPH_VERSION;
  }

  get connected(): boolean {
    return Boolean(this.get("page_id") && this.get("page_token"));
  }
}

export function isGraphVersion(value: unknown): value is string {
  return typeof value === "string" && /^v\d{1,3}\.\d{1,2}$/.test(value);
}

export async function loadFbSettings(service: SupabaseClient): Promise<FbSettings> {
  const { data, error } = await service.from("fb_settings").select("key, value, updated_at");
  if (error) throw new Error(`Failed to load the Facebook settings: ${error.message}`);
  return new FbSettings(new Map((data ?? []).map((row) => [row.key as string, row as Row])));
}

export async function saveFbSettings(
  service: SupabaseClient,
  userId: string,
  values: Partial<Record<FbSettingKey, string | null>>,
): Promise<void> {
  const now = new Date().toISOString();
  const upserts = Object.entries(values)
    .filter(([, value]) => value)
    .map(([key, value]) => ({ key, value: value as string, updated_at: now, updated_by: userId }));
  const removals = Object.entries(values).filter(([, value]) => !value).map(([key]) => key);
  if (upserts.length) {
    const { error } = await service.from("fb_settings").upsert(upserts, { onConflict: "key" });
    if (error) throw new Error(`Failed to save the Facebook settings: ${error.message}`);
  }
  if (removals.length) {
    const { error } = await service.from("fb_settings").delete().in("key", removals);
    if (error) throw new Error(`Failed to clear the Facebook settings: ${error.message}`);
  }
}

/** "…abcd": enough to recognise a secret, not enough to use it. */
export function secretHint(value: string): string | null {
  if (!value) return null;
  return value.length > 8 ? `…${value.slice(-4)}` : "…";
}
