"use client";

import { ArrowRight, Clock, ExternalLink, Mail, MapPin, Phone } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import Breadcrumbs from "@/components/Breadcrumbs";
import Link from "@/components/link";
import type { StoreDayHours, StorePageInfo } from "@/lib/store-pages";
import type { StoreLocation } from "@/types";

export type StoreDetailLink = {
  name: string;
  /** Locale-less href. */
  href: string;
  /** Second line, e.g. the address of another store. */
  detail?: string;
};

type StoreDetailProps = {
  store: StoreLocation;
  info: StorePageInfo;
  hours: StoreDayHours[];
  mapEmbedUrl: string | null;
  directionsUrl: string;
  menuCategories: StoreDetailLink[];
  otherStores: StoreDetailLink[];
};

const SECTION_HEADING = "font-serif text-2xl text-brand-dark mb-3";

export default function StoreDetail({
  store,
  info,
  hours,
  mapEmbedUrl,
  directionsUrl,
  menuCategories,
  otherStores,
}: StoreDetailProps) {
  const t = useTranslations("StorePage");
  const tCrumbs = useTranslations("Breadcrumbs");
  const locale = useLocale();

  const name = info.displayName;
  const suburb = store.suburb ?? info.area;
  const orderUrl = store.deliveryUrl?.trim() || null;
  const intro = t(`intro.${info.copyKey ?? "generic"}`, {
    name,
    address: store.address,
  });

  return (
    <div className="min-h-screen bg-brand-cream font-sans">
      {/* Hero */}
      <section className="relative overflow-hidden bg-brand-teal-deep">
        <div className="tile-pattern text-brand-lime" />
        <div className="relative max-w-[1280px] mx-auto px-6 md:px-16 pt-14 pb-10">
          <p className="hero-eyebrow mb-4">
            {t(info.bar ? "eyebrowBar" : "eyebrow", { suburb })}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-serif text-white text-4xl md:text-5xl leading-tight">
              {name}
            </h1>
            {info.halal ? (
              <span className="text-[11px] px-2.5 py-1 bg-green-100 text-green-800 font-bold uppercase tracking-wide rounded-full">
                {t("halalBadge")}
              </span>
            ) : null}
          </div>
          <p className="text-white/60 text-sm mt-3 flex items-start gap-2">
            <MapPin size={15} className="text-brand-amber shrink-0 mt-0.5" />
            <span>{store.address}</span>
          </p>
        </div>
      </section>

      <div className="max-w-[1280px] mx-auto px-6 py-8">
        <Breadcrumbs
          label={tCrumbs("label")}
          className="mb-6"
          items={[
            { label: tCrumbs("home"), href: "/" },
            { label: tCrumbs("stores"), href: "/stores" },
            { label: name },
          ]}
        />

        <div className="grid lg:grid-cols-5 gap-8">
          {/* Intro, actions and details */}
          <div className="lg:col-span-3">
            <p className="text-brand-dark/80 text-base md:text-lg leading-relaxed mb-6">
              {intro}
            </p>

            <div className="flex flex-wrap gap-3 mb-8">
              {orderUrl ? (
                <a
                  href={orderUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full inline-flex items-center gap-2 bg-brand-red text-white px-6 py-3 font-semibold text-sm hover:bg-brand-red/90 transition-colors"
                >
                  {t("cta.orderOnline")} <ExternalLink size={14} />
                </a>
              ) : null}
              <a
                href={directionsUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="rounded-full inline-flex items-center gap-2 border border-brand-red text-brand-red px-6 py-3 font-semibold text-sm hover:bg-brand-red hover:text-white transition-colors"
              >
                {t("cta.getDirections")} <ExternalLink size={14} />
              </a>
              <Link
                href="/menu"
                className="rounded-full inline-flex items-center gap-2 bg-brand-dark text-white px-6 py-3 font-semibold text-sm hover:bg-brand-dark/80 transition-colors"
              >
                {t("cta.viewMenu")}
              </Link>
            </div>

            <div className="rounded-2xl grid sm:grid-cols-2 gap-6 bg-white border border-gray-200 p-6">
              <div className="space-y-5">
                <div>
                  <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.15em] text-brand-dark/50 mb-1.5">
                    <MapPin size={13} className="text-brand-red" />
                    {t("details.addressHeading")}
                  </h2>
                  <address className="not-italic text-sm text-brand-dark leading-relaxed">
                    {store.address}
                  </address>
                </div>
                {store.phone ? (
                  <div>
                    <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.15em] text-brand-dark/50 mb-1.5">
                      <Phone size={13} className="text-brand-red" />
                      {t("details.phoneHeading")}
                    </h2>
                    <a
                      href={`tel:${store.phone.replace(/[^\d+]/g, "")}`}
                      className="text-sm font-semibold text-brand-dark hover:text-brand-red transition-colors"
                    >
                      {store.phone}
                    </a>
                  </div>
                ) : null}
                {store.email ? (
                  <div>
                    <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.15em] text-brand-dark/50 mb-1.5">
                      <Mail size={13} className="text-brand-red" />
                      {t("details.emailHeading")}
                    </h2>
                    <a
                      href={`mailto:${store.email}`}
                      className="text-sm font-semibold text-brand-dark hover:text-brand-red transition-colors break-all"
                    >
                      {store.email}
                    </a>
                  </div>
                ) : null}
              </div>

              {hours.length > 0 ? (
                <div>
                  <h2 className="flex items-center gap-2 text-xs font-bold uppercase tracking-[0.15em] text-brand-dark/50 mb-1.5">
                    <Clock size={13} className="text-brand-red" />
                    {t("details.hoursHeading")}
                  </h2>
                  <table className="w-full text-sm text-brand-dark">
                    <tbody>
                      {hours.map(({ day, hours: range }) => (
                        <tr key={day} className="border-b border-gray-100 last:border-0">
                          <th
                            scope="row"
                            className="py-1.5 pr-4 text-left font-medium text-brand-dark/70"
                          >
                            {t(`details.days.${day}`)}
                          </th>
                          <td className="py-1.5 text-right tabular-nums">
                            {range ?? t("details.closed")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
            </div>
          </div>

          {/* Map */}
          {mapEmbedUrl ? (
            <div className="rounded-2xl lg:col-span-2 overflow-hidden border border-gray-200 shadow-lg min-h-[360px] lg:min-h-0">
              <iframe
                src={mapEmbedUrl}
                width="100%"
                height="100%"
                style={{ border: 0, minHeight: 360 }}
                allowFullScreen
                loading="lazy"
                referrerPolicy="no-referrer-when-downgrade"
                title={t("map.title", { name })}
              />
            </div>
          ) : null}
        </div>

        {/* Menu categories */}
        {menuCategories.length > 0 ? (
          <section className="mt-12">
            <h2 className={SECTION_HEADING}>{t("menu.heading", { name })}</h2>
            <p className="text-sm text-brand-dark/70 mb-4 max-w-2xl">
              {t("menu.body")}
            </p>
            <ul className="flex flex-wrap gap-2">
              {menuCategories.map((category) => (
                <li key={category.href}>
                  <Link
                    href={category.href}
                    className="rounded-full inline-flex items-center border border-gray-200 bg-white px-4 py-2 text-sm font-medium text-brand-dark hover:border-brand-red hover:text-brand-red transition-colors"
                  >
                    {category.name}
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              href="/menu"
              className="inline-flex items-center gap-1.5 mt-4 text-sm font-semibold text-brand-red hover:underline"
            >
              {t("menu.fullMenu")} <ArrowRight size={14} />
            </Link>
          </section>
        ) : null}

        {/* Nearby suburbs */}
        {info.nearbySuburbs.length > 0 ? (
          <section className="mt-12">
            <h2 className={SECTION_HEADING}>{t("nearby.heading", { suburb })}</h2>
            <p className="text-sm md:text-base text-brand-dark/80 leading-relaxed max-w-3xl">
              {t("nearby.body", {
                name,
                suburbs: new Intl.ListFormat(locale, {
                  style: "long",
                  type: "conjunction",
                }).format(info.nearbySuburbs),
              })}
            </p>
          </section>
        ) : null}

        {/* Catering and deals */}
        <section className="mt-12">
          <h2 className={SECTION_HEADING}>{t("services.heading")}</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <div className="rounded-2xl bg-white border border-gray-200 p-6">
              <h3 className="font-serif text-lg text-brand-dark mb-1.5">
                {t("services.cateringTitle", { area: info.area })}
              </h3>
              <p className="text-sm text-brand-dark/70 mb-3">
                {t("services.cateringBody")}
              </p>
              <Link
                href="/catering"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-red hover:underline"
              >
                {t("services.cateringCta")} <ArrowRight size={14} />
              </Link>
            </div>
            <div className="rounded-2xl bg-white border border-gray-200 p-6">
              <h3 className="font-serif text-lg text-brand-dark mb-1.5">
                {t("services.dealsTitle")}
              </h3>
              <p className="text-sm text-brand-dark/70 mb-3">
                {t("services.dealsBody")}
              </p>
              <Link
                href="/promotions"
                className="inline-flex items-center gap-1.5 text-sm font-semibold text-brand-red hover:underline"
              >
                {t("services.dealsCta")} <ArrowRight size={14} />
              </Link>
            </div>
          </div>
        </section>

        {/* Other stores */}
        {otherStores.length > 0 ? (
          <section className="mt-12 mb-4">
            <h2 className={SECTION_HEADING}>{t("otherStores.heading")}</h2>
            <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {otherStores.map((other) => (
                <li key={other.href}>
                  <Link
                    href={other.href}
                    className="rounded-2xl group block h-full bg-white border border-gray-200 p-4 hover:border-brand-red/50 hover:shadow-sm transition-all"
                  >
                    <span className="block font-semibold text-sm text-brand-dark group-hover:text-brand-red transition-colors">
                      {other.name}
                    </span>
                    {other.detail ? (
                      <span className="block text-xs text-brand-dark/55 mt-1">
                        {other.detail}
                      </span>
                    ) : null}
                  </Link>
                </li>
              ))}
            </ul>
            <Link
              href="/stores"
              className="inline-flex items-center gap-1.5 mt-4 text-sm font-semibold text-brand-red hover:underline"
            >
              {t("otherStores.all")} <ArrowRight size={14} />
            </Link>
          </section>
        ) : null}
      </div>
    </div>
  );
}
