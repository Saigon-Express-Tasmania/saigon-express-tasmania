import AppImage from "@/components/AppImage";
import Link from "@/components/link";
import { getCategoryCatalogByKind } from "@/lib/supabase/categories";
import { CATERING_CATEGORIES_ANCHOR } from "@/lib/catering-item-routes";
import SplitWords, { countWords } from "@/components/home/SplitWords";
import { ChevronRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { CSSProperties } from "react";

const CATERING_GRID_LIMIT = 8;
const FALLBACK_IMAGE = "/placeholder.svg";
const GRID_IMAGE_SIZES =
  "(max-width: 640px) 45vw, (max-width: 1024px) 30vw, 16vw";

type CateringGridCell = {
  groupId: number;
  name: string;
  image: string;
  href: string;
};

async function getCateringGridCells(): Promise<CateringGridCell[]> {
  const { categories, categoryGroups } =
    await getCategoryCatalogByKind("catering");

  return categoryGroups
    .map((group) => {
      // `categories` are pre-sorted by display order, so the first match is the
      // lowest sort_order category within the group.
      const firstCategory = categories.find(
        (category) => category.categoryGroupId === group.id,
      );
      if (!firstCategory) return null;

      const cell: CateringGridCell = {
        groupId: group.id,
        name: group.name,
        image: group.imageUrl ?? firstCategory.imageUrl ?? FALLBACK_IMAGE,
        href: `/catering?category=${encodeURIComponent(
          firstCategory.alias,
        )}#${CATERING_CATEGORIES_ANCHOR}`,
      };
      return cell;
    })
    .filter((cell): cell is CateringGridCell => cell !== null)
    .slice(0, CATERING_GRID_LIMIT);
}

export default async function HomeCateringSection() {
  const t = await getTranslations("Home");
  const cells = await getCateringGridCells();

  return (
    <section className="relative overflow-hidden bg-brand-green-deep py-20 lg:py-28 text-white">
      <div className="tile-pattern text-brand-lime" />
      <div className="pointer-events-none absolute -left-32 top-0 h-80 w-80 rounded-full bg-brand-green/40 blur-3xl" />
      <div className="relative max-w-[1280px] mx-auto px-4">
        <div className="grid gap-8 lg:grid-cols-[1.2fr_1fr] lg:items-end">
          <div>
            <span data-anim="up" className="section-label !text-brand-lime">
              {t("catering.label")}
            </span>
            <h2
              data-anim="words"
              style={{ "--d": 100 } as CSSProperties}
              className="font-serif text-4xl md:text-5xl lg:text-6xl text-white mt-4"
            >
              <SplitWords text={t("catering.titleLine1")} />
              <br />
              <span className="text-brand-gold italic">
                <SplitWords
                  text={t("catering.titleLine2")}
                  start={countWords(t("catering.titleLine1"))}
                />
              </span>
            </h2>
          </div>
          <div data-anim="right" style={{ "--d": 250 } as CSSProperties}>
            <p className="text-white/80 text-base md:text-lg leading-relaxed mb-6">
              {t("catering.description")}
            </p>
            <Link href="/catering" className="btn-amber">
              {t("catering.cta")} <ChevronRight size={16} />
            </Link>
          </div>
        </div>

        {cells.length > 0 ? (
          <div className="mt-14 grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-4 sm:gap-5">
            {cells.map((cell, i) => (
              <Link
                key={`catering-group-${cell.groupId}`}
                href={cell.href}
                data-anim="pop"
                style={{ "--d": 120 + i * 90 } as CSSProperties}
                className="group flex flex-col items-center text-center"
              >
                <div className="relative w-full aspect-square rounded-3xl bg-white p-1.5 shadow-[0_18px_30px_-18px_rgba(0,0,0,0.7)] ring-1 ring-white/20 transition-all duration-300 group-hover:-translate-y-1.5 group-hover:-rotate-3 group-hover:ring-4 group-hover:ring-brand-amber">
                  <div className="relative w-full h-full overflow-hidden rounded-[1.15rem]">
                    <AppImage
                      src={cell.image}
                      alt={cell.name}
                      fill
                      sizes={GRID_IMAGE_SIZES}
                      className="object-cover group-hover:scale-105 transition-transform duration-500"
                    />
                  </div>
                </div>
                <span className="mt-3.5 text-xs font-bold uppercase tracking-[0.08em] leading-tight text-white/90 group-hover:text-brand-gold transition-colors">
                  {cell.name}
                </span>
              </Link>
            ))}
          </div>
        ) : null}
      </div>
    </section>
  );
}
