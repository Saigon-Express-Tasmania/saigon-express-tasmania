import AppImage from "@/components/AppImage";
import HomeBestSellersSection from "@/components/home/HomeBestSellersSection";
import HomeCateringSection from "@/components/home/HomeCateringSection";
import HomeFeaturedReviewsSection from "@/components/home/HomeFeaturedReviewsSection";
import HomeNewsSection from "@/components/home/HomeNewsSection";
import HomeOurFoodCategoryPills from "@/components/home/HomeOurFoodCategoryPills";
import HomeWholesaleCategoryPills from "@/components/home/HomeWholesaleCategoryPills";
import HeroVideo from "@/components/home/HeroVideo";
import HomeMotion from "@/components/home/HomeMotion";
import SplitWords, { countWords } from "@/components/home/SplitWords";
import "@/components/home/home-motion.css";
import LazyImage from "@/components/LazyImage";
import Link from "@/components/link";

import { getTranslations } from "next-intl/server";
import { ArrowDown, ChevronRight, MapPin, ShoppingCart } from "lucide-react";
import type { CSSProperties } from "react";

// ── Food photography ──────────────────────────────────────────────────────────
const IMGS = {
  ourFood: "/manus-storage/saigo_express__hero_Native_5d9afb69.webp",
  catering: "/manus-storage/catering-hero-counter_71eb7271.jpg",
  cateringBox: "/manus-storage/SaigonFeastBox_6c26a5d8.jpg",
  signature: "/manus-storage/crispyroastporkbanhmi_ce355122.jpg",
  wholesale: "/manus-storage/wholesale-restaurant-counter_2d79d665.jpg",
};

/** Bento gallery under "Our food": the first tile is the large one. */
const GALLERY_IMAGES = [
  "/manus-storage/_Q7A0084addedcontrastandsat_4c8d6b63.jpg",
  "/manus-storage/banh-mi-2_7d02846f.jpg",
  "/manus-storage/pho-2_4fc44f9f.jpg",
  "/manus-storage/bun-bowl-1_3b12ea6c.jpg",
  "/nutritions/halal-chicken-prawn-salad.webp",
] as const;

const CATEGORY_IMAGES = [
  "/manus-storage/hero-stir-fried-noodles_84d4beca.jpg",
  "/manus-storage/saigo_express__Hot_plate_chicken_lemongrass_and_chilli_NativeLarge_421583fc.webp",
  "/manus-storage/saigo_express__Roasted_pork_and_roasted_duck_NativeLarge_aff2e8e9.webp",
] as const;

/** One accent per "Something for everyone" card: chilli, saffron, herb. */
const CATEGORY_ACCENTS = [
  {
    bar: "bg-brand-red",
    text: "text-brand-red",
    chip: "bg-brand-red text-white",
  },
  {
    bar: "bg-brand-amber",
    text: "text-[#8A5300]",
    chip: "bg-brand-amber text-brand-dark",
  },
  {
    bar: "bg-brand-green",
    text: "text-brand-green",
    chip: "bg-brand-green text-white",
  },
] as const;

/** `width` × `height` is each file's own size: it reserves the logo's space before it loads. */
const FEATURED_IN_LOGOS: Array<{
  src: string;
  alt: string;
  width: number;
  height: number;
  className: string;
}> = [
  {
    src: "/images/themercury.png",
    alt: "The Mercury",
    width: 512,
    height: 129,
    className: "h-9 md:h-11",
  },
  {
    src: "/images/pulse-tasmania-blue.png",
    alt: "Pulse Tasmania",
    width: 160,
    height: 160,
    className: "h-12 md:h-18",
  },
  {
    src: "/images/urban-list.svg",
    alt: "Urban List",
    width: 221,
    height: 108,
    className: "h-9 md:h-12",
  },
  {
    src: "/images/delicious-100-runner.png",
    alt: "delicious.",
    width: 245,
    height: 200,
    className: "h-12 md:h-18",
  },
  {
    src: "/images/agfg-recommended.png",
    alt: "Australian Good Food Guide",
    width: 273,
    height: 200,
    className: "h-12 md:h-18",
  },
];

/** Stagger delay (ms) for a `data-anim` block. */
function delay(ms: number): CSSProperties {
  return { "--d": ms } as CSSProperties;
}

export default async function Home() {
  const t = await getTranslations("Home");

  const heroLine1 = t("hero.titleLine1");
  const heroLine2 = t("hero.titleLine2");
  const marqueeItems = t.raw("marquee.items") as string[];
  // One description per mosaic photo, in the order of GALLERY_IMAGES.
  const mosaicAlts = t.raw("ourFood.mosaicAlts") as string[];
  const categoryItems = t.raw("categories.items") as Array<{
    title: string;
    desc: string;
  }>;

  return (
    <div
      data-home-motion
      className="home-motion min-h-screen bg-brand-cream text-brand-dark"
    >
      <HomeMotion />

      {/* ── HERO ────────────────────────────────────────────────────────── */}
      <section
        data-hero
        className="hm-hero relative h-[88vh] min-h-[600px] overflow-hidden bg-brand-plum-deep"
      >
        <div className="hm-hero-media absolute inset-0">
          <HeroVideo />
        </div>
        <div className="hero-wash absolute inset-0" />
        <div className="hm-orbs" aria-hidden>
          <span className="hm-orb hm-orb-1" />
          <span className="hm-orb hm-orb-2" />
          <span className="hm-orb hm-orb-3" />
          <span className="hm-orb hm-orb-4" />
        </div>
        <div className="hm-spotlight" aria-hidden />

        <div className="hm-hero-content relative z-10 h-full flex flex-col justify-end pb-16 md:pb-20 px-5 md:px-12 lg:px-20 max-w-[1280px] mx-auto">
          <span className="hm-hero-badge inline-flex items-center gap-2 mb-5 text-[0.7rem] md:text-xs font-bold tracking-[0.16em] uppercase text-brand-dark bg-brand-gold px-4 py-2 rounded-full w-fit shadow-lg shadow-black/20">
            <span className="h-1.5 w-1.5 rounded-full bg-brand-red" />
            {t("hero.badge")}
          </span>
          <h1 className="hm-hero-title font-serif text-white text-[2.75rem] sm:text-6xl lg:text-[5.25rem] leading-[1.02] max-w-3xl mb-6 drop-shadow-[0_2px_18px_rgba(0,0,0,0.35)]">
            <SplitWords text={heroLine1} />
            <br />
            <span className="relative inline-block italic text-brand-gold">
              <SplitWords text={heroLine2} start={countWords(heroLine1)} />
              <svg
                className="hm-swoosh"
                viewBox="0 0 300 20"
                preserveAspectRatio="none"
                aria-hidden
              >
                <path
                  d="M4 13 C 52 3, 104 18, 158 9 S 256 4, 296 12"
                  pathLength={1}
                />
              </svg>
            </span>
          </h1>
          <p className="hm-hero-fade text-white/85 text-base md:text-lg max-w-xl mb-9 font-sans leading-relaxed">
            {t("hero.description")}
          </p>
          <div className="flex flex-wrap gap-3">
            <span
              data-magnetic
              className="hm-hero-fade"
              style={{ "--hd": 120 } as CSSProperties}
            >
              <Link
                href="/menu"
                className="btn-red hm-pulse !px-7 !py-3.5 !text-base"
              >
                <ShoppingCart size={18} /> {t("hero.orderOnline")}
              </Link>
            </span>
            <span
              data-magnetic
              className="hm-hero-fade"
              style={{ "--hd": 220 } as CSSProperties}
            >
              <Link href="/catering" className="btn-outline-white !py-3.5">
                {t("hero.catering")}
              </Link>
            </span>
            <span
              data-magnetic
              className="hm-hero-fade"
              style={{ "--hd": 320 } as CSSProperties}
            >
              <Link href="/stores" className="btn-outline-white !py-3.5">
                <MapPin size={16} /> {t("hero.findUs")}
              </Link>
            </span>
          </div>
        </div>

        {/* Rotating seal: decoration only, repeats the hero badge text. */}
        <div className="hm-seal hidden lg:block z-10" aria-hidden>
          <svg className="hm-seal-ring" viewBox="0 0 150 150">
            <defs>
              <path
                id="hm-seal-path"
                d="M 75,75 m -60,0 a 60,60 0 1,1 120,0 a 60,60 0 1,1 -120,0"
              />
            </defs>
            <text>
              <textPath
                href="#hm-seal-path"
                textLength={368}
                lengthAdjust="spacing"
              >
                {`${t("hero.badge")} ✦ `}
              </textPath>
            </text>
          </svg>
          <span className="hm-seal-core">
            <ArrowDown size={26} strokeWidth={2.5} />
          </span>
        </div>
      </section>

      {/* ── MARQUEE TICKER ──────────────────────────────────────────────── */}
      <div className="hm-marquee relative bg-brand-amber py-3.5 overflow-hidden">
        <div className="flex animate-marquee whitespace-nowrap">
          {[...marqueeItems, ...marqueeItems].map((item, i) => (
            <span
              key={i}
              className="flex items-center gap-4 mx-4 text-brand-dark text-sm font-bold tracking-[0.12em] uppercase"
            >
              {item}
              <span className="hm-star text-brand-red">✦</span>
            </span>
          ))}
        </div>
      </div>

      {/* ── CATERING ─────────────────────────────────── */}
      <HomeCateringSection />

      {/* ── OUR FOOD ─────────────────────────────────── */}
      <section className="bg-brand-glow py-20 lg:py-28 relative overflow-hidden">
        <div className="max-w-[1280px] mx-auto px-4 grid lg:grid-cols-[1.15fr_1fr] gap-12 lg:gap-16 items-center">
          <div className="relative lg:order-1">
            <div
              data-anim="frame-bl"
              style={delay(450)}
              className="absolute -bottom-4 -left-4 h-full w-full rounded-[2rem] bg-brand-amber"
            />
            <div className="relative overflow-hidden rounded-[2rem] bg-brand-sand shadow-[0_30px_60px_-30px_rgba(74,22,56,0.55)]">
              <div data-anim="wipe" className="relative w-full aspect-[5/4]">
                <AppImage
                  src={IMGS.ourFood}
                  alt={t("ourFood.imageAlt")}
                  fill
                  sizes="(max-width: 1024px) 100vw, 680px"
                  className="object-cover"
                />
              </div>
            </div>
            <div
              data-anim="pop"
              style={delay(700)}
              className="absolute -bottom-6 right-4 md:right-8 max-w-[80%]"
            >
              <div className="hm-float bg-white rounded-2xl px-5 py-4 shadow-xl border-l-4 border-brand-green">
                <p className="text-[0.7rem] font-bold tracking-[0.16em] uppercase text-brand-green mb-1">
                  {t("ourFood.badgeTitle")}
                </p>
                <p className="text-sm font-medium text-brand-dark">
                  {t("ourFood.badgeSubtitle")}
                </p>
              </div>
            </div>
          </div>

          <div className="lg:order-2">
            <span data-anim="up" className="section-label mb-4">
              {t("ourFood.label")}
            </span>
            <h2
              data-anim="words"
              style={delay(100)}
              className="font-serif text-4xl md:text-5xl lg:text-6xl text-brand-dark mb-6"
            >
              <SplitWords text={t("ourFood.titleLine1")} />
              <br />
              <span className="text-brand-red italic">
                <SplitWords
                  text={t("ourFood.titleLine2")}
                  start={countWords(t("ourFood.titleLine1"))}
                />
              </span>
            </h2>
            <p
              data-anim="up"
              style={delay(250)}
              className="text-brand-dark/70 text-base md:text-lg leading-relaxed mb-7"
            >
              {t("ourFood.description")}
            </p>
            <div data-anim="up" style={delay(350)}>
              <HomeOurFoodCategoryPills />
              <Link href="/menu" className="btn-red">
                {t("ourFood.cta")} <ChevronRight size={16} />
              </Link>
            </div>
          </div>
        </div>

        <div className="max-w-[1280px] mx-auto px-4 mt-20 lg:mt-24 grid grid-cols-2 md:grid-cols-4 md:grid-rows-2 gap-3 md:gap-4">
          {GALLERY_IMAGES.map((src, i) => (
            <Link
              key={src}
              href="/menu"
              data-anim={i === 0 ? "wipe" : "zoom"}
              style={delay(i === 0 ? 0 : 150 + i * 110)}
              className={`group relative overflow-hidden rounded-2xl md:rounded-3xl ${
                i === 0
                  ? "hm-kenburns col-span-2 md:row-span-2 aspect-[16/10] md:aspect-auto"
                  : "aspect-square md:aspect-[4/3]"
              }`}
            >
              <LazyImage
                src={src}
                alt={mosaicAlts[i] ?? t("ourFood.mosaicAlt")}
                wrapperClassName="w-full h-full"
                sizes={
                  i === 0
                    ? "(max-width: 768px) 100vw, 640px"
                    : "(max-width: 768px) 50vw, 320px"
                }
                className="group-hover:scale-105 transition-transform duration-700"
              />
            </Link>
          ))}
        </div>
      </section>

      {/* ── SIGNATURE ─────────────────────────────────── */}
      <section className="relative overflow-hidden bg-brand-red text-white">
        <div className="tile-pattern text-white" />
        <div className="hm-ghost hidden md:block" aria-hidden>
          {t("signature.titleLine1")} {t("signature.titleLine2")}{" "}
          {t("signature.titleLine1")} {t("signature.titleLine2")}
        </div>
        <div className="relative max-w-[1280px] mx-auto grid lg:grid-cols-2 items-stretch">
          <div className="px-5 md:px-10 lg:pl-4 lg:pr-14 py-16 lg:py-24 flex flex-col justify-center">
            <span
              data-anim="up"
              className="section-label !text-brand-gold mb-4"
            >
              {t("signature.label")}
            </span>
            <h2
              data-anim="words"
              style={delay(100)}
              className="font-serif text-white text-5xl md:text-6xl lg:text-7xl mb-5"
            >
              <SplitWords text={t("signature.titleLine1")} />
              <br />
              <span className="italic text-brand-gold">
                <SplitWords
                  text={t("signature.titleLine2")}
                  start={countWords(t("signature.titleLine1"))}
                />
              </span>
            </h2>
            <p
              data-anim="up"
              style={delay(300)}
              className="text-white/85 text-lg max-w-md mb-8"
            >
              {t("signature.description")}
            </p>
            <div data-anim="up" style={delay(400)}>
              <Link href="/menu" className="btn-white">
                {t("signature.cta")} <ChevronRight size={16} />
              </Link>
            </div>
          </div>
          <div
            data-anim="zoom"
            style={delay(150)}
            className="relative min-h-[18rem] lg:min-h-[30rem] lg:my-10 lg:mr-4"
          >
            <div className="hm-steam hidden lg:block" aria-hidden>
              <i />
              <i />
              <i />
            </div>
            <div className="hm-parallax absolute inset-0 overflow-hidden lg:rounded-[2.5rem] lg:shadow-[0_30px_60px_-25px_rgba(38,10,30,0.8)] lg:rotate-1">
              <AppImage
                src={IMGS.signature}
                alt={t("signature.imageAlt")}
                fill
                sizes="(max-width: 1024px) 100vw, 640px"
                quality={90}
                className="object-cover object-center"
              />
            </div>
          </div>
        </div>
      </section>

      {/* ── SOMETHING FOR EVERYONE ────────────────── */}
      <section className="py-20 lg:py-28 bg-brand-cream">
        <div className="max-w-[1280px] mx-auto px-4">
          <div className="text-center mb-14">
            <span data-anim="up" className="section-label">
              {t("categories.label")}
            </span>
            <h2
              data-anim="words"
              style={delay(100)}
              className="font-serif text-4xl md:text-5xl lg:text-6xl text-brand-dark mt-4"
            >
              <SplitWords text={t("categories.title")} />
            </h2>
          </div>
          <div className="grid md:grid-cols-3 gap-6 lg:gap-8">
            {categoryItems.map((cat, i) => {
              const accent = CATEGORY_ACCENTS[i % CATEGORY_ACCENTS.length];
              return (
                <div
                  key={i}
                  data-anim="flip"
                  style={delay(i * 140)}
                  className="flex"
                >
                  <Link
                    href="/menu"
                    data-tilt
                    className="group relative flex w-full flex-col bg-white overflow-hidden rounded-3xl border border-brand-dark/5 shadow-[0_18px_44px_-24px_rgba(74,22,56,0.35)] hover:shadow-[0_30px_60px_-24px_rgba(74,22,56,0.45)]"
                  >
                    <div className="relative overflow-hidden aspect-[4/3]">
                      <LazyImage
                        src={CATEGORY_IMAGES[i]}
                        alt={cat.title}
                        wrapperClassName="w-full h-full"
                        className="group-hover:scale-105 transition-transform duration-700"
                      />
                      <span
                        className={`absolute left-4 top-4 z-[2] flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold shadow-md ${accent.chip}`}
                      >
                        {i + 1}
                      </span>
                    </div>
                    <div className={`h-1.5 ${accent.bar}`} />
                    <div className="flex flex-1 flex-col p-6">
                      <h3 className="font-serif text-2xl text-brand-dark mb-2">
                        {cat.title}
                      </h3>
                      <p className="text-sm text-brand-dark/65 leading-relaxed">
                        {cat.desc}
                      </p>
                      <span
                        className={`mt-auto pt-5 inline-flex items-center gap-1 text-sm font-bold ${accent.text}`}
                      >
                        {t("signature.cta")}
                        <ChevronRight
                          size={15}
                          className="transition-transform group-hover:translate-x-1"
                        />
                      </span>
                    </div>
                  </Link>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      <HomeBestSellersSection />

      {/* ── WHOLESALE ─────────────────────────────── */}
      <section className="relative overflow-hidden bg-brand-teal-deep py-20 lg:py-28 text-white">
        <div className="tile-pattern text-brand-lime" />
        <div className="relative max-w-[1280px] mx-auto px-4 grid lg:grid-cols-2 gap-12 lg:gap-16 items-center">
          <div className="hm-parallax-soft relative">
            <div
              data-anim="frame-tr"
              style={delay(450)}
              className="absolute -top-4 -right-4 h-full w-full rounded-[2rem] bg-brand-amber"
            />
            <div
              data-anim="wipe"
              className="relative w-full aspect-[3/2] rounded-[2rem] overflow-hidden shadow-2xl"
            >
              <AppImage
                src={IMGS.wholesale}
                alt={t("wholesale.imageAlt")}
                fill
                sizes="(max-width: 1024px) 100vw, 640px"
                className="object-cover"
              />
            </div>
          </div>
          <div>
            <span data-anim="up" className="section-label !text-brand-lime">
              {t("wholesale.label")}
            </span>
            <h2
              data-anim="words"
              style={delay(100)}
              className="font-serif text-white text-4xl md:text-5xl lg:text-6xl mt-4 mb-5"
            >
              <SplitWords text={t("wholesale.titleLine1")} />
              <br />
              <span className="text-brand-gold italic">
                <SplitWords
                  text={t("wholesale.titleLine2")}
                  start={countWords(t("wholesale.titleLine1"))}
                />
              </span>
            </h2>
            <p
              data-anim="up"
              style={delay(250)}
              className="text-white/75 text-base md:text-lg leading-relaxed mb-7"
            >
              {t("wholesale.description")}
            </p>
            <div data-anim="up" style={delay(350)}>
              <HomeWholesaleCategoryPills />
              <Link href="/wholesale/landing-shop" className="btn-amber">
                {t("wholesale.cta")} <ChevronRight size={16} />
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* ── GET THE APP ─────────────────────────────────────────────────── */}
      {/* <section className="py-16 bg-brand-cream border-b border-gray-100">
        <div className="max-w-[1280px] mx-auto px-4 flex flex-col md:flex-row items-center justify-between gap-6 reveal">
          <div>
            <span className="section-label">{t("getApp.label")}</span>
            <h2 className="font-serif text-3xl text-brand-dark mt-2">
              {t("getApp.title")}
            </h2>
            <p className="text-brand-dark/60 text-sm mt-2">
              {t("getApp.description")}
            </p>
          </div>
          <Link href="/get-the-app" className="btn-red flex-shrink-0">
            {t("getApp.cta")} <ChevronRight size={16} />
          </Link>
        </div>
      </section> */}

      {/* ── AS FEATURED IN ──────────────────────────────────────────────── */}
      <section className="bg-white py-12 md:py-14">
        <div className="max-w-[1280px] mx-auto px-4 text-center">
          <span data-anim="up" className="section-label">
            {t("featuredIn.label")}
          </span>
          <p
            data-anim="up"
            style={delay(100)}
            className="mt-3 mb-9 text-sm md:text-base text-brand-dark/60 max-w-xl mx-auto leading-relaxed"
          >
            {t("featuredIn.tagline")}
          </p>

          <div
            data-anim="up"
            style={delay(150)}
            className="flex flex-wrap items-center justify-center gap-x-10 gap-y-6 md:gap-x-14 rounded-3xl border border-brand-dark/8 bg-brand-cream px-6 py-8"
          >
            {FEATURED_IN_LOGOS.map((logo, i) => (
              <div
                key={logo.src}
                data-anim="pop"
                style={delay(350 + i * 110)}
                className="hm-wiggle flex shrink-0 items-center justify-center mix-blend-multiply"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={logo.src}
                  alt={logo.alt}
                  width={logo.width}
                  height={logo.height}
                  loading="lazy"
                  decoding="async"
                  className={`w-auto object-contain ${logo.className}`}
                />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ── NEWS ────────────────────────────────────────────────────────── */}
      <HomeNewsSection />

      {/* ── BECOME A PARTNER CTA ────────────────────────────────────────── */}
      <section className="bg-white px-4 pb-20 pt-4">
        <div
          data-anim="zoom"
          className="hm-gradient-shift relative max-w-[1280px] mx-auto overflow-hidden rounded-[2.5rem] bg-gradient-to-br from-brand-red via-brand-red-deep to-brand-plum px-6 py-16 md:px-12 md:py-20 text-center text-white shadow-[0_40px_80px_-40px_rgba(74,22,56,0.8)]"
        >
          <div className="tile-pattern text-white" />
          <div className="hm-float-slow pointer-events-none absolute -right-20 -top-24 h-72 w-72 rounded-full bg-brand-amber/40 blur-3xl" />
          <div
            className="hm-float-slow pointer-events-none absolute -left-24 -bottom-28 h-72 w-72 rounded-full bg-brand-gold/25 blur-3xl"
            style={delay(400)}
          />
          <div className="relative">
            <h2
              data-anim="words"
              style={delay(250)}
              className="font-serif text-white text-4xl md:text-5xl lg:text-6xl mb-5"
            >
              <span className="hm-wave">
                <SplitWords text={t("partner.title")} />
              </span>
            </h2>
            <p
              data-anim="up"
              style={delay(450)}
              className="text-white/85 text-base md:text-lg max-w-xl mx-auto mb-9"
            >
              {t("partner.description")}
            </p>
            <div
              data-anim="up"
              style={delay(550)}
              className="flex flex-wrap gap-3 md:gap-4 justify-center"
            >
              <Link href="/wholesale" className="btn-amber">
                {t("partner.wholesale")}
              </Link>
              <Link href="/franchise" className="btn-outline-white">
                {t("partner.franchise")}
              </Link>
              <Link href="/catering" className="btn-outline-white">
                {t("partner.catering")}
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* <GetApp /> */}
      <HomeFeaturedReviewsSection />
    </div>
  );
}
