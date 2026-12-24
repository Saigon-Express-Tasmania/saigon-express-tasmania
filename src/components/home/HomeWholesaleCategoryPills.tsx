import Link from "@/components/link";
import { getRandomCategoriesByKind } from "@/lib/supabase/categories";

export default async function HomeWholesaleCategoryPills() {
  const wholesaleContents = await getRandomCategoriesByKind("wholesale", 6);

  if (wholesaleContents.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-2.5 mb-9">
      {wholesaleContents.map((content) => (
        <Link
          key={`wholesale-category-${content.id}`}
          className="inline-flex items-center px-4 py-2 rounded-full border border-white/20 bg-white/10 text-white/90 text-xs font-semibold transition-colors hover:border-brand-gold hover:bg-brand-gold hover:text-brand-dark"
          href={`/wholesale/landing-shop?category=${encodeURIComponent(content.alias)}`}
        >
          {content.name}
        </Link>
      ))}
    </div>
  );
}
