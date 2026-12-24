"use client";

import { useState } from "react";
import AppImage from "@/components/AppImage";
import Link from "@/components/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Tag, Clock, ChevronRight, Sparkles } from "lucide-react";
import { ShareDealButton } from "@/components/ShareDealButton";
import { SITE_ORIGIN } from "@/lib/site-origin";
import { useTranslations, useLocale } from "next-intl";
import type { Promotion } from "@/types";

const LOGO_URL = "/manus-storage/saigon-express-logo-transparent_62bc8ecb.png";
const FALLBACK_IMG =
  "/manus-storage/saigon-express-logo-transparent_62bc8ecb.png";

function PromotionCard({ promo }: { promo: Promotion }) {
  const t = useTranslations("Promotions.card");
  const locale = useLocale();

  const [imageSrc, setImageSrc] = useState(promo.imageUrl ?? FALLBACK_IMG);
  const isExternal = promo.ctaHref?.startsWith("http");

  // Format date in the user's locale; fall back gracefully
  const expiresLabel = promo.expiresAt
    ? t("expires", {
        date: new Date(promo.expiresAt).toLocaleDateString(
          locale === "vi" ? "vi-VN" : "en-AU",
          { day: "numeric", month: "short", year: "numeric" },
        ),
      })
    : null;

  const cta = (
    <Button className="bg-red-700 hover:bg-red-800 text-white w-full sm:w-auto gap-1.5">
      {promo.ctaLabel ?? t("defaultCta")}
      <ChevronRight className="w-4 h-4" />
    </Button>
  );

  // Build a URL-safe slug from the title for anchor linking
  const slug = promo.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)/g, "");
  const dealUrl = `${SITE_ORIGIN}/promotions#${slug}`;

  return (
    <Card
      id={slug}
      className="overflow-hidden rounded-3xl border border-white/10 bg-white/8 backdrop-blur-sm hover:bg-white/10 transition-colors group"
    >
      <div className="relative h-48 overflow-hidden">
        <AppImage
          src={imageSrc}
          alt={promo.title}
          fill
          className="object-cover group-hover:scale-105 transition-transform duration-500"
          onError={() => setImageSrc(FALLBACK_IMG)}
        />
        <div className="absolute inset-0 bg-gradient-to-t from-black/70 via-black/20 to-transparent" />
        {promo.discountLabel && (
          <div className="absolute top-3 right-3 bg-brand-gold text-black font-black text-sm px-3 py-1 rounded-full shadow-lg">
            {promo.discountLabel}
          </div>
        )}
        {promo.badge && (
          <div className="absolute top-3 left-3">
            <Badge className="bg-red-700 text-white border-0 text-xs font-semibold">
              <Tag className="w-3 h-3 mr-1" />
              {promo.badge}
            </Badge>
          </div>
        )}
      </div>
      <CardContent className="p-5 space-y-3">
        <h3 className="text-white font-bold text-lg leading-snug">
          {promo.title}
        </h3>
        {promo.description && (
          <p className="text-white/70 text-sm leading-relaxed">
            {promo.description}
          </p>
        )}
        {expiresLabel && (
          <div className="flex items-center gap-1.5 text-brand-gold/90 text-xs">
            <Clock className="w-3.5 h-3.5" />
            {expiresLabel}
          </div>
        )}
        <div className="pt-1 flex flex-wrap items-center gap-2">
          {isExternal ? (
            <a href={promo.ctaHref!} target="_blank" rel="noopener noreferrer">
              {cta}
            </a>
          ) : (
            <Link href={promo.ctaHref ?? "/menu"}>{cta}</Link>
          )}
          <ShareDealButton
            title={promo.title}
            description={promo.description}
            url={dealUrl}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export default function Promotions({
  promotions,
}: {
  promotions: Promotion[];
}) {
  const t = useTranslations("Promotions");

  return (
    <div className="min-h-screen bg-gradient-to-b from-brand-red-deep via-brand-plum to-brand-plum-deep">
      {/* Navbar spacer */}
      <div className="h-16" />

      {/* Hero */}
      <section className="relative py-16 px-4 text-center overflow-hidden">
        <div className="absolute inset-0 opacity-5">
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,_white_1px,_transparent_1px)] bg-[length:32px_32px]" />
        </div>
        <div className="relative max-w-2xl mx-auto space-y-4">
          <div className="flex items-center justify-center gap-2 text-brand-gold text-sm font-semibold tracking-widest uppercase">
            <Sparkles className="w-4 h-4" />
            {t("hero.eyebrow")}
            <Sparkles className="w-4 h-4" />
          </div>
          <h1 className="font-serif text-4xl sm:text-5xl lg:text-6xl text-white leading-tight">
            {t("hero.heading")}
          </h1>
          <p className="text-white/70 text-lg">{t("hero.subheading")}</p>
          <div className="flex items-center justify-center gap-3 pt-2">
            <AppImage
              src={LOGO_URL}
              alt={t("hero.logoAlt")}
              width={180}
              height={40}
              loading="eager"
              sizes="128px"
              className="h-10 w-auto object-contain opacity-80"
            />
          </div>
        </div>
      </section>

      {/* Promotions grid */}
      <section className="max-w-6xl mx-auto px-4 pb-20">
        {promotions.length === 0 && (
          <div className="text-center py-20 text-white/60">
            <Sparkles className="w-12 h-12 mx-auto mb-4 opacity-40" />
            <p className="text-xl font-semibold text-white/80">
              {t("empty.heading")}
            </p>
            <p className="mt-2">{t("empty.body")}</p>
            <Link href="/menu">
              <Button className="mt-6 bg-red-700 hover:bg-red-800 text-white">
                {t("empty.browseMenu")}
              </Button>
            </Link>
          </div>
        )}

        {promotions.length > 0 && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {promotions.map((promo) => (
              <PromotionCard key={promo.id} promo={promo} />
            ))}
          </div>
        )}
      </section>

      {/* Bottom CTA */}
      <section className="border-t border-white/10 py-12 px-4 text-center">
        <p className="text-white/60 text-sm mb-4">{t("bottomCta.nudge")}</p>
        <div className="flex flex-col sm:flex-row gap-3 justify-center">
          <Link href="/#get-the-sg-app">
            <Button className="bg-brand-gold hover:bg-brand-amber text-black font-bold gap-2">
              <Sparkles className="w-4 h-4" />
              {t("bottomCta.getApp")}
            </Button>
          </Link>
          <Link href="/menu">
            <Button
              variant="outline"
              className="border-white/30 text-white hover:bg-white/10 bg-transparent"
            >
              {t("bottomCta.browseMenu")}
            </Button>
          </Link>
        </div>
      </section>
    </div>
  );
}
