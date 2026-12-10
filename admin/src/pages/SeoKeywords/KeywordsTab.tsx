import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight, Loader2, Pencil, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { loadKeywords, loadPosts, postStatus, usedKeywords, type PostRow } from '@/lib/ai/scopes/blog/data';
import {
  KEYWORD_STATUSES,
  PRIORITIES,
  inSeason,
  normalizeKeyword,
  rowSeason,
  seasonLabel,
  type KeywordRow,
} from '../../../../supabase/functions/_shared/seo/keywords.ts';
import { hobartDate } from '../../../../supabase/functions/_shared/seo/season.ts';
import { KeywordDialog } from './KeywordDialog';
import { EMPTY_KEYWORD, deleteKeyword, formFromRow, saveKeyword, type KeywordForm } from './keywordForm';

const PAGE_SIZE = 50;
const ALL = 'all';

type Filters = {
  search: string;
  priority: string;
  status: string;
  group: string;
  language: string;
  blogOnly: boolean;
  unusedOnly: boolean;
  inSeasonOnly: boolean;
};

const INITIAL_FILTERS: Filters = {
  search: '',
  priority: ALL,
  status: 'active',
  group: ALL,
  language: ALL,
  blogOnly: false,
  unusedOnly: false,
  inSeasonOnly: false,
};

function FilterSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: string;
  options: readonly string[];
  onChange: (value: string) => void;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger className="w-36" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={ALL}>All {label.toLowerCase()}</SelectItem>
        {options.map((option) => (
          <SelectItem key={option} value={option}>
            {option}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The SEO keyword list (public.seo_keywords): filter, add, edit, retire. */
export function KeywordsTab() {
  const [rows, setRows] = useState<KeywordRow[]>([]);
  const [posts, setPosts] = useState<PostRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filters, setFilters] = useState<Filters>(INITIAL_FILTERS);
  const [page, setPage] = useState(0);
  const [editing, setEditing] = useState<{ id?: number; form: KeywordForm } | null>(null);
  const [saving, setSaving] = useState(false);

  const reload = useCallback(async () => {
    try {
      const [keywords, list] = await Promise.all([loadKeywords(), loadPosts()]);
      setRows(keywords);
      setPosts(list);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  const used = useMemo(() => usedKeywords(posts), [posts]);
  const month = hobartDate().month;
  const groups = useMemo(() => [...new Set(rows.map((row) => row.keyword_group))].sort(), [rows]);

  const filtered = useMemo(() => {
    const query = normalizeKeyword(filters.search);
    return rows.filter(
      (row) =>
        (!query || `${row.normalized} ${row.category.toLowerCase()} ${normalizeKeyword(row.notes)}`.includes(query)) &&
        (filters.priority === ALL || row.priority === filters.priority) &&
        (filters.status === ALL || row.status === filters.status) &&
        (filters.group === ALL || row.keyword_group === filters.group) &&
        (filters.language === ALL || row.language === filters.language) &&
        (!filters.blogOnly || row.target_page === '/news') &&
        (!filters.unusedOnly || !used.has(row.normalized)) &&
        (!filters.inSeasonOnly || inSeason(rowSeason(row), month) === true),
    );
  }, [rows, filters, used, month]);

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const shown = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const blogTopics = rows.filter((row) => row.target_page === '/news' && row.status === 'active');
  const unusedBlog = blogTopics.filter((row) => !used.has(row.normalized)).length;

  const setFilter = <K extends keyof Filters>(key: K, value: Filters[K]) => {
    setFilters((prev) => ({ ...prev, [key]: value }));
    setPage(0);
  };

  const save = async (form: KeywordForm) => {
    setSaving(true);
    try {
      await saveKeyword(form, editing?.id);
      toast.success(editing?.id ? 'Keyword saved.' : 'Keyword added.');
      setEditing(null);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!editing?.id) return;
    if (!window.confirm(`Delete "${editing.form.keyword}" for good? Setting its status to "retired" keeps its history.`)) return;
    setSaving(true);
    try {
      await deleteKeyword(editing.id);
      toast.success('Keyword deleted.');
      setEditing(null);
      await reload();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const usedBy = (row: KeywordRow): PostRow | undefined => used.get(row.normalized);

  return (
    <Card>
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
        <div className="space-y-1.5">
          <CardTitle>Keywords</CardTitle>
          <CardDescription>
            What we want to rank for in Google. Blog topics (target page /news) feed the AI assistant&apos;s Blog scope
            and the blog generator, which never write two posts for the same keyword.{' '}
            {!loading && `${rows.length} keywords, ${blogTopics.length} active blog topics, ${unusedBlog} not written yet.`}
          </CardDescription>
        </div>
        <Button onClick={() => setEditing({ form: EMPTY_KEYWORD })}>
          <Plus />
          Add keyword
        </Button>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative w-full max-w-xs">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground" />
            <Input
              className="pl-8"
              placeholder="Search keywords and notes"
              value={filters.search}
              onChange={(event) => setFilter('search', event.target.value)}
            />
          </div>
          <FilterSelect label="Priorities" value={filters.priority} options={PRIORITIES} onChange={(v) => setFilter('priority', v)} />
          <FilterSelect label="Statuses" value={filters.status} options={KEYWORD_STATUSES} onChange={(v) => setFilter('status', v)} />
          <FilterSelect label="Groups" value={filters.group} options={groups} onChange={(v) => setFilter('group', v)} />
          <FilterSelect label="Languages" value={filters.language} options={['en', 'vi']} onChange={(v) => setFilter('language', v)} />
          {(
            [
              ['blogOnly', 'Blog topics'],
              ['unusedOnly', 'Not written yet'],
              ['inSeasonOnly', 'In season now'],
            ] as const
          ).map(([key, label]) => (
            <label key={key} className="flex items-center gap-1.5 text-sm">
              <Checkbox checked={filters[key]} onCheckedChange={(on) => setFilter(key, on === true)} />
              {label}
            </label>
          ))}
        </div>

        {error && <p className="rounded-md bg-destructive/10 p-3 text-sm text-destructive">{error}</p>}

        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-sm">
            <thead className="bg-muted/50 text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Keyword</th>
                <th className="px-3 py-2 font-medium">Priority</th>
                <th className="px-3 py-2 font-medium">Group / category</th>
                <th className="px-3 py-2 font-medium">Target page</th>
                <th className="px-3 py-2 font-medium">Season</th>
                <th className="px-3 py-2 text-right font-medium">Searches/mo</th>
                <th className="px-3 py-2 font-medium">Post</th>
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">
                    <Loader2 className="mr-2 inline h-4 w-4 animate-spin" />
                    Loading…
                  </td>
                </tr>
              ) : shown.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-6 text-center text-muted-foreground">
                    No keywords match.
                  </td>
                </tr>
              ) : (
                shown.map((row) => {
                  const post = usedBy(row);
                  const season = seasonLabel(rowSeason(row));
                  return (
                    <tr key={row.id} className="border-t align-top">
                      <td className="px-3 py-2">
                        <div className="font-medium">
                          {row.keyword}
                          {row.language !== 'en' && (
                            <Badge variant="outline" className="ml-1.5 align-middle">
                              {row.language}
                            </Badge>
                          )}
                          {row.status !== 'active' && (
                            <Badge variant="secondary" className="ml-1.5 align-middle">
                              {row.status}
                            </Badge>
                          )}
                        </div>
                        {row.notes && <div className="max-w-md text-xs text-muted-foreground">{row.notes}</div>}
                      </td>
                      <td className="px-3 py-2">{row.priority}</td>
                      <td className="px-3 py-2 text-xs">
                        {row.keyword_group}
                        <div className="text-muted-foreground">{row.category}</div>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">{row.target_page}</td>
                      <td className="px-3 py-2 text-xs">
                        {season ? (
                          <span className={inSeason(rowSeason(row), month) ? 'font-medium text-emerald-700' : ''}>{season}</span>
                        ) : (
                          '—'
                        )}
                        {row.needs_research && <div className="text-muted-foreground">research</div>}
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums">{row.avg_monthly_searches ?? '—'}</td>
                      <td className="px-3 py-2 text-xs">
                        {post ? (
                          <span title={post.title}>
                            #{post.id} {postStatus(post)}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="px-3 py-2 text-right">
                        <Button
                          variant="ghost"
                          size="icon"
                          className="h-8 w-8"
                          aria-label={`Edit ${row.keyword}`}
                          onClick={() => setEditing({ id: row.id, form: formFromRow(row) })}
                        >
                          <Pencil className="h-4 w-4" />
                        </Button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <div className="flex items-center justify-between text-sm text-muted-foreground">
          <span>
            {filtered.length} of {rows.length}
          </span>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="icon" disabled={page === 0} onClick={() => setPage(page - 1)} aria-label="Previous page">
              <ChevronLeft />
            </Button>
            <span>
              {page + 1} / {pages}
            </span>
            <Button
              variant="outline"
              size="icon"
              disabled={page + 1 >= pages}
              onClick={() => setPage(page + 1)}
              aria-label="Next page"
            >
              <ChevronRight />
            </Button>
          </div>
        </div>
      </CardContent>

      {editing && (
        <KeywordDialog
          open
          initial={editing.form}
          title={editing.id ? 'Edit keyword' : 'Add keyword'}
          saving={saving}
          onOpenChange={(open) => !open && setEditing(null)}
          onSave={(form) => void save(form)}
          onDelete={editing.id ? () => void remove() : undefined}
        />
      )}
    </Card>
  );
}
