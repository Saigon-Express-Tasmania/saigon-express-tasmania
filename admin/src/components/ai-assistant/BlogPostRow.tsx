import { useMemo, useState } from 'react';
import { Eye, ImageOff } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { postColumns, withPreviewPhotos, type PostAfter, type PostPhoto } from '@/lib/ai/blog-apply';
import type { ChangeRow } from '@/lib/ai/types';
import { wordCount } from '../../../../supabase/functions/_shared/blog/article.ts';
import { BlogPostPreviewDialog, type PreviewPost } from './BlogPostPreviewDialog';
import { fieldLabel, formatValue, isLongText } from './format';

/** Fields of an edited post shown in the list of changes (the body is summed up by its word count). */
const SHOWN_EDIT_FIELDS = [
  'title',
  'excerpt',
  'category',
  'primary_keyword',
  'tags',
  'featured_image_url',
  'slug',
  'show_wholesale_cta',
];

const words = (value: unknown) => wordCount(typeof value === 'string' ? value : '').toLocaleString('en-AU');

/** A new or edited blog post in a proposal: the cover, the facts that matter for SEO, and a preview. */
export function BlogPostRow({ row }: { row: ChangeRow }) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const after = row.after as PostAfter;
  const photos = (after._photos ?? []) as PostPhoto[];
  const isNew = !row.before;
  // Before it is applied the draft shows its photos' previews; after, the stored ones.
  // (withPreviewPhotos reads _photos, which postColumns drops, so it goes first.)
  const shown = useMemo(() => postColumns(withPreviewPhotos(after)), [after]);

  const preview = useMemo<PreviewPost | null>(() => {
    if (isNew) return shown as unknown as PreviewPost;
    if (typeof shown.content !== 'string' && typeof shown.title !== 'string') return null;
    return {
      title: String(shown.title ?? row.label),
      slug: String(shown.slug ?? row.before?.slug ?? ''),
      content: String(shown.content ?? '(The body is not changed.)'),
      excerpt: (shown.excerpt as string | undefined) ?? (row.before?.excerpt as string | undefined) ?? null,
      featured_image_url: (shown.featured_image_url as string | undefined) ?? null,
      category: (shown.category as string | undefined) ?? null,
      tags: (shown.tags as string[] | undefined) ?? null,
      primary_keyword: (shown.primary_keyword as string | undefined) ?? null,
    };
  }, [isNew, row.before, row.label, shown]);

  const cover = typeof shown.featured_image_url === 'string' ? shown.featured_image_url : null;
  const tags = Array.isArray(shown.tags) ? (shown.tags as string[]) : [];
  const relatedCount = Array.isArray(after.related_post_ids) ? after.related_post_ids.length : null;

  return (
    <div className="space-y-2">
      {isNew ? (
        <>
          {cover ? (
            <img src={cover} alt="" className="aspect-video w-full rounded-md border object-cover" />
          ) : (
            <div className="flex aspect-video w-full items-center justify-center gap-1.5 rounded-md border text-muted-foreground">
              <ImageOff className="h-4 w-4" /> No cover photo
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1">
            {typeof shown.category === 'string' && <Badge variant="secondary">{shown.category}</Badge>}
            <Badge variant="outline">{shown.is_published ? 'Published' : 'Draft'}</Badge>
            <span className="text-muted-foreground">{words(shown.content)} words</span>
          </div>
          {typeof shown.excerpt === 'string' && <p className="text-muted-foreground">{shown.excerpt}</p>}
          <dl className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-0.5">
            <dt className="text-muted-foreground">Keyword</dt>
            <dd>{formatValue('primary_keyword', shown.primary_keyword)}</dd>
            <dt className="text-muted-foreground">Address</dt>
            <dd className="break-all">/news/{String(shown.slug ?? '')}</dd>
            <dt className="text-muted-foreground">Tags</dt>
            <dd>{tags.length ? tags.join(', ') : '(none)'}</dd>
            {relatedCount != null && (
              <>
                <dt className="text-muted-foreground">Related</dt>
                <dd>{relatedCount ? `${relatedCount} posts` : '(none)'}</dd>
              </>
            )}
          </dl>
        </>
      ) : (
        <div className="space-y-1">
          {SHOWN_EDIT_FIELDS.filter((key) => key in after).map((key) => (
            <div key={key} className={isLongText(key) ? '' : 'flex flex-wrap items-baseline gap-x-1'}>
              <span className="text-muted-foreground">{fieldLabel(key)}: </span>
              <span className="text-muted-foreground line-through decoration-muted-foreground/50">
                {formatValue(key, row.before?.[key])}
              </span>
              {!isLongText(key) && <span aria-hidden>→</span>}
              <span className={isLongText(key) ? 'block' : 'font-medium'}>{formatValue(key, after[key])}</span>
            </div>
          ))}
          {'content' in after && (
            <p>
              <span className="text-muted-foreground">Body: </span>
              {words(row.before?.content)} → {words(after.content)} words
            </p>
          )}
          {'related_post_ids' in after && (
            <p>
              <span className="text-muted-foreground">Related posts: </span>
              {formatValue('related_post_ids', row.before?.related_post_ids)} →{' '}
              {formatValue('related_post_ids', after.related_post_ids)}
            </p>
          )}
        </div>
      )}

      {photos.length > 0 && (
        <ul className="space-y-0.5 text-muted-foreground">
          {photos.map((photo) => (
            <li key={`${photo.role}-${photo.key}`}>
              {photo.role === 'cover' ? 'Cover' : `Photo ${photo.slot ?? ''}`.trim()}: {photo.credit}
            </li>
          ))}
        </ul>
      )}

      {preview && (
        <>
          <Button variant="outline" size="sm" className="h-7" onClick={() => setPreviewOpen(true)}>
            <Eye />
            Preview article
          </Button>
          <BlogPostPreviewDialog post={preview} open={previewOpen} onOpenChange={setPreviewOpen} />
        </>
      )}
    </div>
  );
}
