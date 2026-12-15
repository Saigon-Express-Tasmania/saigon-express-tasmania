import { useMemo } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { previewDocument } from '../../../../supabase/functions/_shared/blog/article.ts';

export type PreviewPost = {
  title: string;
  slug: string;
  category?: string | null;
  excerpt?: string | null;
  tags?: string[] | null;
  is_published?: boolean | null;
  published_at?: string | null;
  featured_image_url?: string | null;
  content: string;
  primary_keyword?: string | null;
};

/**
 * A blog post as it will read, in a sandboxed frame (no scripts run in it), with the chosen
 * photos' previews in place of the ones still to be stored.
 */
export function BlogPostPreviewDialog({
  post,
  open,
  onOpenChange,
}: {
  post: PreviewPost;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const html = useMemo(() => (open ? previewDocument(post) : ''), [open, post]);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="z-[60] flex h-[90vh] max-w-4xl flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl">
        <DialogHeader className="border-b px-4 py-3">
          <DialogTitle className="truncate pr-8">{post.title}</DialogTitle>
          <DialogDescription>
            Preview of /news/{post.slug}. Stock photos show as small previews until the proposal is applied.
          </DialogDescription>
        </DialogHeader>
        <iframe title={`Preview of ${post.title}`} sandbox="" srcDoc={html} className="min-h-0 w-full flex-1 bg-white" />
      </DialogContent>
    </Dialog>
  );
}
