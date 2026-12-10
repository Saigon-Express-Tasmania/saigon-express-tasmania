/** The keyword row form of the SEO keywords page, and saving it with the admin's session (RLS). */
import supabase from '@/lib/supabase/client';
import {
  needsResearch,
  normalizeKeyword,
  parseSeason,
  type KeywordRow,
} from '../../../../supabase/functions/_shared/seo/keywords.ts';

export type KeywordForm = {
  keyword: string;
  language: string;
  keyword_group: string;
  category: string;
  priority: string;
  target_page: string;
  notes: string;
  season_start: number | null;
  season_end: number | null;
  status: string;
};

export const EMPTY_KEYWORD: KeywordForm = {
  keyword: '',
  language: 'en',
  keyword_group: 'blog',
  category: '',
  priority: 'P2',
  target_page: '/news',
  notes: '',
  season_start: null,
  season_end: null,
  status: 'active',
};

export function formFromRow(row: KeywordRow): KeywordForm {
  return {
    keyword: row.keyword,
    language: row.language,
    keyword_group: row.keyword_group,
    category: row.category,
    priority: row.priority,
    target_page: row.target_page,
    notes: row.notes ?? '',
    season_start: row.season_start,
    season_end: row.season_end,
    status: row.status,
  };
}

/** The row as stored: normalised keyword, season (from the notes when not picked), research flag. */
export function rowFromForm(form: KeywordForm): Omit<KeywordRow, 'id' | 'source' | 'avg_monthly_searches' | 'competition' | 'cpc_low_aud' | 'cpc_high_aud' | 'monthly_searches' | 'volume_updated'> {
  const keyword = form.keyword.replace(/\s+/g, ' ').trim();
  const notes = form.notes.trim();
  const picked = form.season_start != null || form.season_end != null;
  const parsed = picked ? null : parseSeason(notes);
  return {
    keyword,
    normalized: normalizeKeyword(keyword),
    language: form.language,
    keyword_group: form.keyword_group.trim(),
    category: form.category.trim(),
    priority: form.priority,
    target_page: form.target_page.trim(),
    notes,
    season_start: picked ? (form.season_start ?? form.season_end) : (parsed?.start ?? null),
    season_end: picked ? (form.season_end ?? form.season_start) : (parsed?.end ?? null),
    needs_research: needsResearch(notes),
    status: form.status,
  };
}

/** Inserts (no id) or updates a row. A keyword already in the list (same language) is refused. */
export async function saveKeyword(form: KeywordForm, id?: number): Promise<void> {
  const row = rowFromForm(form);
  const { error } = id
    ? await supabase.from('seo_keywords').update(row).eq('id', id)
    : await supabase.from('seo_keywords').insert({ ...row, source: 'manual' });
  if (error) {
    if (error.code === '23505') throw new Error(`"${row.keyword}" is already in the list.`);
    throw new Error(error.message);
  }
}

export async function deleteKeyword(id: number): Promise<void> {
  const { error } = await supabase.from('seo_keywords').delete().eq('id', id);
  if (error) throw new Error(error.message);
}
