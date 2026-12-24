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

/** Category chip colours, cycled across the cards. */
const CHIP_STYLES = [
  "bg-brand-red text-white",
  "bg-brand-amber text-brand-dark",
  "bg-brand-green text-white",
  "bg-brand-teal text-white",
] as const;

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
    <section className="py-20 lg:py-24 bg-white">
      <div className="max-w-[1280px] mx-auto px-4">
        <div className="flex flex-wrap items-end justify-between gap-4 mb-10">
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
        <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-5 lg:gap-6">
          {bestSellers.map((item, i) => (
            <div
              key={item.id}
              data-anim="up"
              style={{ "--d": i * 110 } as CSSProperties}
              className="flex"
            >
              {/* Each card opens its own dish page, so the homepage links
                  straight to the dishes people search for by name. */}
              <Link
                href={menuItemDetailPath(item)}
                data-tilt
                className="group flex w-full flex-col overflow-hidden rounded-3xl border border-brand-dark/8 bg-brand-cream hover:shadow-[0_26px_50px_-20px_rgba(74,22,56,0.32)]"
              >
                <div className="relative aspect-square overflow-hidden bg-brand-sand">
                  <LazyImage
                    src={
                      item.imageUrl ??
                      FALLBACK_IMAGES[i % FALLBACK_IMAGES.length]
                    }
                    alt={item.name}
                    wrapperClassName="w-full h-full"
                    className="group-hover:scale-105 transition-transform duration-700"
                  />
                  {item.category ? (
                    <span
                      className={`absolute left-3 top-3 z-[2] rounded-full px-3 py-1 text-[0.68rem] font-bold uppercase tracking-[0.1em] shadow-md ${CHIP_STYLES[i % CHIP_STYLES.length]}`}
                    >
                      {item.category}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-1 flex-col p-5">
                  <h3 className="font-serif text-xl text-brand-dark leading-tight mb-2">
                    {item.name}
                  </h3>
                  <p className="text-sm text-brand-dark/60 line-clamp-2 mb-4">
                    {item.description}
                  </p>
                  <div className="mt-auto flex items-center justify-end">
                    {/* <span className="font-bold text-brand-dark">
                    ${Number(item.price).toFixed(2)}
                  </span> */}
                    <span className="inline-flex items-center rounded-full bg-brand-red/10 px-4 py-2 text-xs font-bold text-brand-red transition-colors group-hover:bg-brand-red group-hover:text-white">
                      {t("bestSellers.order")}
                    </span>
                  </div>
                </div>
              </Link>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}
