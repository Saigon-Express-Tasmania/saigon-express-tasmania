/**
 * The command-line tools' access to the SEO data in Supabase: the keyword list (public.seo_keywords,
 * which replaced docs/seo/keywords.csv), trend runs, and the Blog & SEO settings saved in the admin
 * (public.ai_settings). Everything here uses the service-role key (SUPABASE_SERVICE_ROLE_KEY), which
 * these tables require; it never leaves this machine.
 *
 * Keyword rows are handed to the tools in the shape the CSV had (strings, `group` for
 * keyword_group), so the commands kept their logic; saveKeywordRows writes back only what changed.
 */
import fs from "node:fs";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { SEO_CONFIG_SETTING, SEO_KEYS, seoSetupFrom } from "../../supabase/functions/_shared/seo/config.ts";
import { needsResearch, normalizeKeyword, parseSeason } from "../../supabase/functions/_shared/seo/keywords.ts";

/**
 * Reads .env.local, .env, admin/.env.local and admin/.env (where the R2 keys may be) into process.env.
 * Values already set win; an empty value (a key not filled in yet) counts as unset.
 */
export function loadScriptEnv(root) {
  for (const file of [".env.local", ".env", "admin/.env.local", "admin/.env"]) loadEnvFile(path.join(root, file));
}

function loadEnvFile(filePath) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined && value !== "") process.env[key] = value;
  }
}

export function supabaseUrl() {
  return process.env.SUPABASE_URL ?? process.env.NEXT_PUBLIC_SUPABASE_URL ?? process.env.VITE_SUPABASE_URL ?? "";
}

/** A service-role client, or null when the key is not set. */
export function maybeServiceClient() {
  const url = supabaseUrl();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createClient(url, key, { auth: { persistSession: false } });
}

export function serviceClient() {
  const client = maybeServiceClient();
  if (!client) {
    throw new Error(
      "The keyword list is in the database: set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local " +
        "(Supabase → Project Settings → API keys). Keep that key out of the repository.",
    );
  }
  return client;
}

/** Pages past PostgREST's 1000-row limit. */
async function selectAll(query) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await query().range(from, from + 999);
    if (error) throw new Error(tableHint(error));
    rows.push(...(data ?? []));
    if (!data || data.length < 1000) return rows;
  }
}

/** A missing SEO table means the migrations are not in this database yet. */
function tableHint(error) {
  return /seo_keywords|seo_trend|schema cache|does not exist/i.test(error.message)
    ? `${error.message}. The SEO tables come with the 20261210140000_blog_seo migration: run npm run supabase:push.`
    : error.message;
}

const text = (value) => (value == null ? "" : String(value));

/** A database row in the CSV shape the commands use. */
function toToolRow(row) {
  const tool = {
    id: Number(row.id),
    keyword: row.keyword,
    language: row.language,
    group: row.keyword_group,
    category: row.category,
    priority: row.priority,
    target_page: row.target_page,
    notes: row.notes,
    avg_monthly_searches: text(row.avg_monthly_searches),
    competition: text(row.competition),
    cpc_low_aud: text(row.cpc_low_aud),
    cpc_high_aud: text(row.cpc_high_aud),
    volume_updated: text(row.volume_updated),
    monthly_searches: row.monthly_searches ?? null,
    season_start: row.season_start,
    season_end: row.season_end,
    needs_research: row.needs_research,
    status: row.status,
    source: row.source,
    // The curated order (the old CSV order) is the id order.
    _order: Number(row.id),
  };
  tool._saved = JSON.stringify(toDbRow(tool));
  return tool;
}

const numberOrNull = (value) => {
  const n = Number(String(value ?? "").split("-")[0]);
  return String(value ?? "").trim() === "" || !Number.isFinite(n) ? null : n;
};

/** The columns stored for a tool row ("1000-10000" keeps its lower bound). */
function toDbRow(row) {
  const notes = text(row.notes).trim();
  const isNew = row.id == null;
  const season = isNew || row.season_start === undefined ? parseSeason(notes) : null;
  const volume = numberOrNull(row.avg_monthly_searches);
  return {
    keyword: text(row.keyword).replace(/\s+/g, " ").trim(),
    normalized: normalizeKeyword(row.keyword),
    language: row.language === "vi" ? "vi" : "en",
    keyword_group: text(row.group).trim() || "unsorted",
    category: text(row.category).trim(),
    priority: ["P1", "P2", "P3"].includes(row.priority) ? row.priority : "P3",
    target_page: text(row.target_page).trim(),
    notes,
    season_start: season ? season.start : (row.season_start ?? null),
    season_end: season ? season.end : (row.season_end ?? null),
    needs_research: isNew ? needsResearch(notes) : Boolean(row.needs_research),
    status: row.status ?? "active",
    avg_monthly_searches: volume == null ? null : Math.max(0, Math.round(volume)),
    competition: text(row.competition).trim() || null,
    cpc_low_aud: numberOrNull(row.cpc_low_aud),
    cpc_high_aud: numberOrNull(row.cpc_high_aud),
    monthly_searches: Array.isArray(row.monthly_searches) && row.monthly_searches.length ? row.monthly_searches : null,
    volume_updated: text(row.volume_updated).trim() || null,
  };
}

/** Every row of public.seo_keywords as stored (KeywordRow in _shared/seo/keywords.ts), in id order. */
export function loadKeywordTable(supabase) {
  return selectAll(() => supabase.from("seo_keywords").select("*").order("id", { ascending: true }));
}

/** Every keyword row in the CSV shape the keyword tool's commands use. */
export async function loadKeywordRows(supabase) {
  return (await loadKeywordTable(supabase)).map(toToolRow);
}

/**
 * Writes new rows (no id) and changed ones. New rows whose keyword is already in the list (same
 * language, accents ignored) are skipped. Returns { inserted, updated, skipped }.
 */
export async function saveKeywordRows(supabase, rows, { source = "manual" } = {}) {
  const taken = new Set(rows.filter((r) => r.id != null).map((r) => `${normalizeKeyword(r.keyword)}|${r.language}`));
  const inserts = [];
  const updates = [];
  let skipped = 0;
  for (const row of rows) {
    const record = toDbRow(row);
    if (record.normalized.length < 2) {
      skipped++;
      continue;
    }
    if (row.id == null) {
      const key = `${record.normalized}|${record.language}`;
      if (taken.has(key)) {
        skipped++;
        continue;
      }
      taken.add(key);
      inserts.push({ ...record, source: row.source ?? source });
    } else if (JSON.stringify(record) !== row._saved) {
      updates.push({ id: row.id, ...record, source: row.source });
    }
  }
  for (let i = 0; i < inserts.length; i += 500) {
    const { error } = await supabase.from("seo_keywords").insert(inserts.slice(i, i + 500));
    if (error) throw new Error(`Saving new keywords failed: ${error.message}`);
  }
  for (let i = 0; i < updates.length; i += 200) {
    const { error } = await supabase.from("seo_keywords").upsert(updates.slice(i, i + 200), { onConflict: "id" });
    if (error) throw new Error(`Saving keyword changes failed: ${error.message}`);
  }
  return { inserted: inserts.length, updated: updates.length, skipped };
}

/** The env value, with GOOGLE_SERVICE_ACCOUNT_FILE (a path) read for GOOGLE_SERVICE_ACCOUNT_JSON. */
function envValue(root, name) {
  const value = process.env[name];
  if (value) return value;
  if (name === "GOOGLE_SERVICE_ACCOUNT_JSON" && process.env.GOOGLE_SERVICE_ACCOUNT_FILE) {
    const file = path.resolve(root, process.env.GOOGLE_SERVICE_ACCOUNT_FILE);
    if (fs.existsSync(file)) return fs.readFileSync(file, "utf8");
  }
  return undefined;
}

/**
 * The Blog & SEO settings in force, as the Edge Functions see them: each key and the options from
 * the admin's Settings page (public.ai_settings), else from .env.local.
 */
export async function loadSeoSetup(root, supabase = maybeServiceClient()) {
  let settings = new Map();
  if (supabase) {
    const names = [SEO_CONFIG_SETTING, ...Object.values(SEO_KEYS).map((k) => k.setting)];
    const { data, error } = await supabase.from("ai_settings").select("key, value").in("key", names);
    if (!error) settings = new Map((data ?? []).map((r) => [r.key, r.value]));
  }
  return seoSetupFrom(
    (key) => settings.get(key),
    (name) => envValue(root, name),
  );
}

/**
 * The Anthropic API key: ANTHROPIC_API_KEY, else the one saved in the admin (Settings → AI assistant).
 * Returns undefined when neither is set.
 */
export async function anthropicApiKey(supabase = maybeServiceClient()) {
  if (process.env.ANTHROPIC_API_KEY) return process.env.ANTHROPIC_API_KEY;
  if (!supabase) return undefined;
  const { data } = await supabase.from("ai_settings").select("value").eq("key", "anthropic_api_key").maybeSingle();
  return data?.value?.trim() || undefined;
}

/** The latest trend run's items (public.seo_trend_items), or null when there is no run. */
export async function loadLatestTrends(supabase) {
  const { data: run, error } = await supabase
    .from("seo_trend_runs")
    .select("id, created_at")
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(tableHint(error));
  if (!run) return null;
  const items = await selectAll(() =>
    supabase
      .from("seo_trend_items")
      .select("term, source, region, volume, period, growth, growth_year, url, note, date")
      .eq("run_id", run.id)
      .order("id", { ascending: true }),
  );
  return { generated_at: run.created_at, items };
}

/** Saves a full trend run (origin "cli") and drops runs older than 120 days. Returns the run id. */
export async function saveTrendRun(supabase, run) {
  const { data, error } = await supabase
    .from("seo_trend_runs")
    .insert({ origin: "cli", sources: run.sources, item_count: run.items.length })
    .select("id")
    .single();
  if (error) throw new Error(`Saving the trend run failed: ${error.message}`);
  const items = run.items.map((item) => ({
    run_id: data.id,
    term: String(item.term).slice(0, 300),
    source: item.source,
    region: item.region ?? null,
    volume: item.volume ?? null,
    period: item.period ?? null,
    growth: item.growth ?? null,
    growth_year: item.growth_year ?? null,
    url: item.url ?? null,
    note: item.note ?? null,
    date: item.date ?? null,
  }));
  for (let i = 0; i < items.length; i += 500) {
    const { error: itemsError } = await supabase.from("seo_trend_items").insert(items.slice(i, i + 500));
    if (itemsError) throw new Error(`Saving the trend items failed: ${itemsError.message}`);
  }
  const cutoff = new Date(Date.now() - 120 * 86_400_000).toISOString();
  await supabase.from("seo_trend_runs").delete().lt("created_at", cutoff);
  return data.id;
}
