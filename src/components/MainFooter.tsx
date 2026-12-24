import AppImage from "@/components/AppImage";
import Link from "@/components/link";
import LocaleSwitcher from "@/components/LocaleSwitcher";
import { PORTAL_LINKS } from "@/config/nav-links";

import { FacebookIcon, InstagramIcon } from "@/components/icons/brand-icons";
import { useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import { useCart } from "@/contexts/CartContext";
import { useSiteSetting } from "@/contexts/SiteContentContext";

const Newsletter = dynamic(() => import("@/components/Newsletter"));
import { openCookieSettings } from "@/lib/cookie-consent";
import { LOGO_IMG_CLASS, LOGO_INTRINSIC, LOGO_URL } from "@/lib/site-images";
import { storeDisplayName, storePagePath } from "@/lib/store-pages";
import type { StoreLocation } from "@/types";

type MainFooterProps = {
  /** Active stores, for the "Our Stores" links. */
  storeLocations?: StoreLocation[];
};

export default function MainFooter({ storeLocations = [] }: MainFooterProps) {
  const t = useTranslations("Home");
  const { cartCount } = useCart();
  const facebookPageLink = useSiteSetting("facebook_page_link")?.trim();
  const instagramPageLink = useSiteSetting("instagram_page_link")?.trim();

  const footerQuickLinks = [
    { href: "/menu", label: t("footer.quickLinks.ourFood") },
    { href: "/our-story", label: t("footer.quickLinks.ourStory") },
    { href: "/catering", label: t("footer.quickLinks.catering") },
    { href: "/wholesale", label: t("footer.quickLinks.wholesaleShop") },
    { href: "/franchise", label: t("footer.quickLinks.franchise") },
    { href: "/careers", label: t("footer.quickLinks.careers") },
    { href: "/faq", label: t("footer.quickLinks.faq") },
  ] as const;

  const footerStores = [...storeLocations]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((store) => ({
      href: storePagePath(store),
      // "Saigon Express North Hobart" → "North Hobart" under "Our Stores".
      label: storeDisplayName(store).replace(/^Saigon Express\s+/, ""),
    }));

  const nutritionLinks = [
    { href: "/nutrition", label: t("footer.nutrition") },
    { href: "/terms-of-service#food-safety", label: t("footer.foodSafety") },
    // { href: "/dietary", label: "Dietary" },
    // { href: "/allergen", label: "Allergen" },
  ] as const;

  return (
    <footer className="relative z-10 overflow-hidden bg-brand-plum-deep text-white/75">
      <div className="brand-ribbon h-1.5" />
      <div className="tile-pattern text-brand-gold !opacity-[0.045]" />
      <div className="pointer-events-none absolute -left-40 -top-40 h-96 w-96 rounded-full bg-brand-red/25 blur-3xl" />
      <div
        className={`relative max-w-[1280px] mx-auto px-4 pt-16 ${cartCount > 0 ? "pb-32" : "pb-8"}`}
      >
        <div className="grid gap-10 mb-12 sm:grid-cols-2 lg:grid-cols-[1.7fr_1fr_1.25fr_1fr_1.25fr]">
          {/* Brand col */}
          <div>
            <AppImage
              src={LOGO_URL}
              alt="Saigon Express Tasmania"
              width={LOGO_INTRINSIC.width}
              height={LOGO_INTRINSIC.height}
              sizes="154px"
              className={`h-12 ${LOGO_IMG_CLASS} mb-5`}
            />
            <p className="text-sm leading-relaxed text-white/65 mb-5 max-w-xs">
              {t("footer.brandDescription")}
            </p>
            <div className="flex gap-3">
              {facebookPageLink ? (
                <a
                  href={facebookPageLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Facebook"
                  className="w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center hover:bg-brand-amber hover:text-brand-dark transition-colors"
                >
                  <FacebookIcon size={15} />
                </a>
              ) : null}
              {instagramPageLink ? (
                <a
                  href={instagramPageLink}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label="Instagram"
                  className="w-10 h-10 rounded-full bg-white/10 text-white flex items-center justify-center hover:bg-brand-amber hover:text-brand-dark transition-colors"
                >
                  <InstagramIcon size={15} />
                </a>
              ) : null}
            </div>
            {/* The site's only language switcher while the header one is hidden. */}
            <LocaleSwitcher
              className="mt-5"
              linkClassName="hover:text-white"
              activeClassName="text-white"
            />
          </div>

          {/* Quick links */}
          <div>
            <h3 className="font-sans text-brand-gold font-bold text-xs mb-4 uppercase tracking-[0.16em]">
              {t("footer.quickLinksTitle")}
            </h3>
            <ul className="space-y-2.5 text-sm">
              {footerQuickLinks.map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    className="hover:text-brand-gold transition-colors"
                  >
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className="font-sans text-brand-gold font-bold text-xs mb-4 uppercase tracking-[0.16em]">
              Nutrition, Dietary and Allergen
            </h3>
            <ul className="space-y-2.5 text-sm">
              {nutritionLinks.map((l) => (
                <li key={l.href}>
                  <Link
                    href={l.href}
                    className="hover:text-brand-gold transition-colors"
                  >
                    {l.label}
                  </Link>
                </li>
              ))}
            </ul>

            {footerStores.length > 0 ? (
              <>
                <h3 className="font-sans text-brand-gold font-bold text-xs mt-8 mb-4 uppercase tracking-[0.16em]">
                  {t("footer.storesTitle")}
                </h3>
                <ul className="space-y-2.5 text-sm">
                  {footerStores.map((store) => (
                    <li key={store.href}>
                      <Link
                        href={store.href}
                        className="hover:text-brand-gold transition-colors"
                      >
                        {store.label}
                      </Link>
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>

          {/* Portals */}
          <div>
            <h3 className="font-sans text-brand-gold font-bold text-xs mb-4 uppercase tracking-[0.16em]">
              {t("footer.portalsTitle")}
            </h3>
            <ul className="space-y-2.5 text-sm">
              {PORTAL_LINKS.map((p) => (
                <li key={p.href}>
                  <Link
                    href={p.href}
                    className="hover:text-brand-gold transition-colors"
                  >
                    {t(`portals.${p.id}`)}
                  </Link>
                </li>
              ))}              
              <li>
                <Link
                  href="/news"
                  className="hover:text-brand-gold transition-colors"
                >
                  {t("footer.news")}
                </Link>
              </li>
              {/* <li>
                <Link
                  href="/get-the-app"
                  className="hover:text-brand-gold transition-colors"
                >
                  {t("footer.getTheApp")}
                </Link>
              </li> */}
            </ul>
            <ul className="mt-6 pt-6 border-t border-white/10 space-y-2.5 text-sm">
              <li>
                <Link
                  href="/privacy-policy"
                  className="hover:text-brand-gold transition-colors"
                >
                  {t("footer.privacyPolicy")}
                </Link>
              </li>
              <li>
                <Link
                  href="/terms-of-service"
                  className="hover:text-brand-gold transition-colors"
                >
                  {t("footer.termsOfService")}
                </Link>
              </li>              
              <li>
                <button
                  type="button"
                  onClick={openCookieSettings}
                  className="hover:text-brand-gold transition-colors text-left"
                >
                  {t("footer.cookieSettings")}
                </button>
              </li>
            </ul>
          </div>

          <Newsletter />
        </div>

        {/* Bottom bar */}
        <div className="border-t border-white/10 pt-6 flex flex-col md:flex-row items-center justify-between gap-3 text-xs text-white/60">
          <p>{t("footer.copyright", { year: new Date().getFullYear() })}</p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <Link href="/stores" className="hover:text-brand-gold transition-colors">
              {t("footer.findStore")}
            </Link>
            <Link
              href="/careers"
              className="hover:text-brand-gold transition-colors"
            >
              {t("footer.careers")}
            </Link>
            <Link href="/faq" className="hover:text-brand-gold transition-colors">
              {t("footer.faq")}
            </Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
