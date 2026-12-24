import Link from "@/components/link";
import { getRandomCategoriesByKind } from "@/lib/supabase/categories";

const PILL_COLORS = ["", "pill-amber", "pill-green", "pill-teal", "pill-plum"] as const;

export default async function HomeOurFoodCategoryPills() {
  const categoryContents = await getRandomCategoriesByKind("menu", 6);

  if (categoryContents.length === 0) {
    return null;
  }

  return (
    <div className="flex flex-wrap gap-2.5 mb-9">
      {categoryContents.map((category, i) => (
        <Link
          key={`ourfood-category-${category.id}`}
          className={`pill-tag ${PILL_COLORS[i % PILL_COLORS.length]}`}
          href={`/menu?category=${encodeURIComponent(category.alias)}`}
        >
          {category.name}
        </Link>
      ))}
    </div>
  );
}
