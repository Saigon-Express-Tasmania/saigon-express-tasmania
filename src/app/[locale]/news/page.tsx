import { getBlogPosts } from "@/lib/supabase/blog-posts";
import News from "@/views/News";
import { staticPageMetadata } from "@/lib/seo-metadata";

export const generateMetadata = staticPageMetadata("news");

export default async function LocaleNewsPage() {
  const posts = await getBlogPosts();
  return <News posts={posts} />;
}
