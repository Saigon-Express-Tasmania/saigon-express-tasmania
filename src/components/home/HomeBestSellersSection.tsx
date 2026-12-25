import LazyImage from "@/components/LazyImage";
import Link from "@/components/link";
import { pickHomeBestSellers } from "@/lib/home-best-sellers";
import { menuItemDetailPath } from "@/lib/menu-item-routes";
import { getMenuItems } from "@/lib/supabase/menu";
import { getTranslations } from "next-intl/server";
import SplitWords from "@/components/home/SplitWords";
import { ChevronRight } from "lucide-react";
import type { CSSProperties } from "react";

const FALLBACK_IMAGES = [
  "/manus-storage/banh-mi-2_7d02846f.jpg",
  "/manus-storage/pho-2_4fc44f9f.jpg",
  "/manus-storage/spring-rolls-1_02f22814.jpg",
  "/manus-storage/saigo_express__Vietnamese_Roasted_pork_baguette_Native_81be063f.jpg",
] as const;

/** Category chip colours, cycled across the plates. */
const CHIP_STYLES = [
  "bg-brand-red text-white",
  "bg-brand-amber text-brand-dark",
  "bg-brand-green text-white",
  "bg-brand-teal text-white",
] as const;

/**
 * Where a plate sits on the table: its column's distance from the middle, on a
 * circle of 0.86 times the content width (`--orbit` in lazy-susan.css).
 */
function platePlace(index: number, count: number): CSSProperties {
  const sin = ((index - (count - 1) / 2) * 0.25) / 0.86;
  return {
    "--i": index,
    "--sin": sin.toFixed(4),
    "--cos": Math.sqrt(1 - sin * sin).toFixed(4),
  } as CSSProperties;
}

export default async function HomeBestSellersSection() {
  const [t, menuItems] = await Promise.all([
    getTranslations("Home"),
    getMenuItems(),
  ]);

  const bestSellers = pickHomeBestSellers(menuItems);

  if (bestSellers.length === 0) {
    return null;
  }

  return (
    <section className="pt-20 lg:pt-24 bg-white">
      <div className="max-w-[1280px] mx-auto px-4">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-6 lg:mb-2">
          <div>
            <span data-anim="up" className="section-label">
              {t("bestSellers.label")}
            </span>
            <h2
              data-anim="words"
              style={{ "--d": 100 } as CSSProperties}
              className="font-serif text-4xl md:text-5xl text-brand-dark mt-3"
            >
              <SplitWords text={t("bestSellers.title")} />
            </h2>
          </div>
          <div data-anim="right" style={{ "--d": 200 } as CSSProperties}>
            <Link href="/menu" className="btn-outline !py-2.5 !px-5 !text-sm">
              {t("bestSellers.seeFullMenu")} <ChevronRight size={14} />
            </Link>
          </div>
        </div>
      </div>

      <div data-anim="susan" data-anim-late className="hm-susan">
        <div className="hm-susan-table" aria-hidden>
          <div className="hm-susan-ring" />
        </div>
        <ul
          className="hm-susan-dishes"
          style={{ "--dishes": bestSellers.length } as CSSProperties}
        >
          {bestSellers.map((item, i) => (
            <li key={item.id} style={platePlace(i, bestSellers.length)}>
              {/* Each plate opens its own dish page, so the homepage links
                  straight to the dishes people search for by name. */}
              <Link href={menuItemDetailPath(item)} className="group hm-dish">
                <div className="hm-plate">
                  <div className="hm-plate-china">
                    <div className="hm-plate-food">
                      <LazyImage
                        src={
                          item.imageUrl ??
                          FALLBACK_IMAGES[i % FALLBACK_IMAGES.length]
                        }
                        alt={item.name}
                        sizes="(max-width: 1023px) 60vw, 260px"
                      />
                    </div>
                  </div>
                  {item.category ? (
                    <span
                      className={`hm-plate-chip rounded-full px-3 py-1 text-[0.68rem] font-bold uppercase tracking-[0.1em] shadow-md ${CHIP_STYLES[i % CHIP_STYLES.length]}`}
                    >
                      {item.category}
                    </span>
                  ) : null}
                </div>
                <div className="hm-dish-text mt-6 flex flex-col items-center">
                  <h3 className="font-serif text-xl leading-tight mb-2">
                    {item.name}
                  </h3>
                  <p className="text-sm text-white/75 line-clamp-2 mb-4">
                    {item.description}
                  </p>
                  <span className="inline-flex items-center rounded-full bg-white/12 px-4 py-2 text-xs font-bold text-brand-gold transition-colors group-hover:bg-brand-gold group-hover:text-brand-dark">
                    {t("bestSellers.order")}
                  </span>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}
