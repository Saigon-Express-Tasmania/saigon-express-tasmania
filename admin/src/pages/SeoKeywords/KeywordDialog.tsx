import { useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { KEYWORD_STATUSES, PRIORITIES } from '../../../../supabase/functions/_shared/seo/keywords.ts';
import type { KeywordForm } from './keywordForm';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const NONE = 'none';

function MonthSelect({
  id,
  value,
  onChange,
}: {
  id: string;
  value: number | null;
  onChange: (value: number | null) => void;
}) {
  return (
    <Select value={value ? String(value) : NONE} onValueChange={(v) => onChange(v === NONE ? null : Number(v))}>
      <SelectTrigger id={id} className="w-full">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={NONE}>All year</SelectItem>
        {MONTHS.map((name, index) => (
          <SelectItem key={name} value={String(index + 1)}>
            {name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** Add or edit one keyword row. */
export function KeywordDialog({
  open,
  initial,
  title,
  saving,
  onOpenChange,
  onSave,
  onDelete,
}: {
  open: boolean;
  initial: KeywordForm;
  title: string;
  saving: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (form: KeywordForm) => void;
  onDelete?: () => void;
}) {
  // Mounted afresh for each row (see KeywordsTab), so the form starts from `initial`.
  const [form, setForm] = useState(initial);
  const set = <K extends keyof KeywordForm>(key: K, value: KeywordForm[K]) => setForm((prev) => ({ ...prev, [key]: value }));
  const valid = form.keyword.trim().length >= 2 && form.category.trim() && form.keyword_group.trim() && form.target_page.trim();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            Blog topics have the target page /news. A season puts the topic first in those months; &quot;research&quot;
            in the notes makes the writer look up fresh facts.
          </DialogDescription>
        </DialogHeader>
        <form
          id="keyword-form"
          className="grid gap-4 sm:grid-cols-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (valid) onSave(form);
          }}
        >
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="kw-keyword">Keyword</Label>
            <Input id="kw-keyword" value={form.keyword} onChange={(e) => set('keyword', e.target.value)} autoFocus />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-group">Group</Label>
            <Input
              id="kw-group"
              placeholder="dish, cuisine, catering, location, blog…"
              value={form.keyword_group}
              onChange={(e) => set('keyword_group', e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-category">Category</Label>
            <Input id="kw-category" value={form.category} onChange={(e) => set('category', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-priority">Priority</Label>
            <Select value={form.priority} onValueChange={(v) => set('priority', v)}>
              <SelectTrigger id="kw-priority" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRIORITIES.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-language">Language</Label>
            <Select value={form.language} onValueChange={(v) => set('language', v)}>
              <SelectTrigger id="kw-language" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="en">English</SelectItem>
                <SelectItem value="vi">Vietnamese</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="kw-target">Target page</Label>
            <Input id="kw-target" value={form.target_page} onChange={(e) => set('target_page', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-season-start">Season from</Label>
            <MonthSelect id="kw-season-start" value={form.season_start} onChange={(v) => set('season_start', v)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-season-end">Season to</Label>
            <MonthSelect id="kw-season-end" value={form.season_end} onChange={(v) => set('season_end', v)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="kw-notes">Notes</Label>
            <Textarea id="kw-notes" rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="kw-status">Status</Label>
            <Select value={form.status} onValueChange={(v) => set('status', v)}>
              <SelectTrigger id="kw-status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {KEYWORD_STATUSES.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </form>
        <DialogFooter className="gap-2 sm:justify-between">
          {onDelete ? (
            <Button type="button" variant="ghost" className="text-destructive" disabled={saving} onClick={onDelete}>
              Delete
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" form="keyword-form" disabled={saving || !valid}>
              {saving && <Loader2 className="animate-spin" />}
              Save
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
