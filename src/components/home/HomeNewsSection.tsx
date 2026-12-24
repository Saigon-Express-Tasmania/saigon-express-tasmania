import LazyImage from "@/components/LazyImage";
import Link from "@/components/link";
import { getBlogPosts } from "@/lib/supabase/blog-posts";
import { resolvePublicAssetUrl } from "@/lib/resolve-site-url";
import type { BlogPost } from "@/types";
import SplitWords from "@/components/home/SplitWords";
import { getLocale, getTranslations } from "next-intl/server";
import type { CSSProperties } from "react";

const HOME_NEWS_LIMIT = 3;
const NEWS_FALLBACK_IMAGE = "/manus-storage/news-story-began_47dbdf79.jpg";

const ACCENT_BARS = [
  "bg-brand-red",
  "bg-brand-amber",
  "bg-brand-green",
] as const;

function formatPublishedDate(
  iso: string | null,
  locale: string,
): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(locale === "vi" ? "vi-VN" : "en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

export default async function HomeNewsSection() {
  const [t, locale, allPosts] = await Promise.all([
    getTranslations("Home"),
    getLocale(),
    getBlogPosts(),
  ]);
  const newsPosts = allPosts.slice(0, HOME_NEWS_LIMIT);

  if (newsPosts.length === 0) {
    return null;
  }

  return (
    <section className="py-16 lg:py-20 bg-white">
      <div className="max-w-[1280px] mx-auto px-4">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
          <div>
            <span data-anim="up" className="section-label">
              {t("news.label")}
            </span>
            <h2
              data-anim="words"
              style={{ "--d": 100 } as CSSProperties}
              className="font-serif text-4xl md:text-5xl text-brand-dark mt-3"
            >
              <SplitWords text={t("news.title")} />
            </h2>
          </div>
          <div data-anim="right" style={{ "--d": 200 } as CSSProperties}>
            <Link href="/news" className="btn-outline !py-2.5 !px-5 !text-sm">
              {t("news.viewAll")} →
            </Link>
          </div>
        </div>
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-6 lg:gap-8">
          {newsPosts.map((post: BlogPost, i) => {
            const publishedLabel = formatPublishedDate(
              post.publishedAt,
              locale,
            );
            const newsLogoUrl = resolvePublicAssetUrl(post.newsLogoImageUrl);

            return (
              <div
                key={post.id}
                data-anim="flip"
                style={{ "--d": i * 130 } as CSSProperties}
                className="h-full"
              >
                <article className="group h-full overflow-hidden rounded-3xl border border-brand-dark/8 bg-brand-cream card-lift">
                  <Link
                    href={`/news/${post.slug}`}
                    className="flex h-full flex-col"
                  >
                    <div className="relative aspect-[16/9] overflow-hidden bg-brand-sand">
                      <LazyImage
                        src={post.featuredImageUrl ?? NEWS_FALLBACK_IMAGE}
                        alt={post.title}
                        wrapperClassName="w-full h-full"
                        className="h-full w-full object-cover transition-transform duration-700 group-hover:scale-105"
                      />
                      <div
                        className={`absolute inset-x-0 bottom-0 z-[2] h-1.5 ${ACCENT_BARS[i % ACCENT_BARS.length]}`}
                      />
                    </div>
                    <div className="flex flex-1 flex-col p-6">
                      <div className="mb-3 flex flex-wrap items-center gap-3">
                        {newsLogoUrl ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img
                            src={newsLogoUrl}
                            alt={post.category}
                            className="block h-8 w-auto max-w-[120px] object-contain object-left"
                          />
                        ) : (
                          <span className="news-badge">{post.category}</span>
                        )}
                        {publishedLabel && (
                          <p className="text-xs font-semibold uppercase tracking-wide text-brand-dark/50">
                            {publishedLabel}
                          </p>
                        )}
                      </div>
                      <h3 className="m-0 line-clamp-3 font-serif text-xl leading-snug text-brand-dark transition-colors group-hover:text-brand-red">
                        {post.title}
                      </h3>
                      {post.excerpt && (
                        <p className="mt-3 line-clamp-3 text-[15px] leading-relaxed text-brand-dark/65">
                          {post.excerpt}
                        </p>
                      )}
                      <span className="mt-auto pt-5 text-[13px] font-bold tracking-[0.08em] text-brand-red">
                        {t("news.readMore")} →
                      </span>
                    </div>
                  </Link>
                </article>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
