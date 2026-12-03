"use client";

import { useLocale, useTranslations } from "next-intl";
import { SUPPORTED_LOCALES } from "@/config/localize";
import { getPathname, usePathname } from "@/i18n/navigation";
import { cn } from "@/lib/utils";

const LOCALE_COOKIE = "NEXT_LOCALE";
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

type LocaleSwitcherProps = {
  className?: string;
  /** Classes for the inactive (clickable) language. */
  linkClassName?: string;
  /** Classes for the current language. */
  activeClassName?: string;
};

/**
 * Links the current page to its other-language version with plain, crawlable
 * `<a href>`s (`/menu` ↔ `/vi/menu`). The click handler stores the choice in
 * next-intl's locale cookie so the middleware does not redirect back.
 */
export default function LocaleSwitcher({
  className,
  linkClassName,
  activeClassName,
}: LocaleSwitcherProps) {
  const t = useTranslations("LocaleSwitcher");
  const currentLocale = useLocale();
  const pathname = usePathname();

  return (
    <nav
      aria-label={t("label")}
      className={cn("flex items-center gap-1.5 text-sm", className)}
    >
      {SUPPORTED_LOCALES.map((locale, index) => {
        const isCurrent = locale === currentLocale;
        return (
          <span key={locale} className="flex items-center gap-1.5">
            {index > 0 ? (
              <span aria-hidden="true" className="opacity-40">
                /
              </span>
            ) : null}
            {isCurrent ? (
              <span
                aria-current="true"
                lang={locale}
                className={cn("font-semibold", activeClassName)}
              >
                {locale.toUpperCase()}
              </span>
            ) : (
              <a
                href={getPathname({ locale, href: pathname })}
                hrefLang={locale}
                lang={locale}
                aria-label={t("switchTo", { language: t(locale) })}
                title={t(locale)}
                className={cn(
                  "opacity-70 transition-opacity hover:opacity-100",
                  linkClassName,
                )}
                onClick={() => {
                  document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${ONE_YEAR_SECONDS}; samesite=lax`;
                }}
              >
                {locale.toUpperCase()}
              </a>
            )}
          </span>
        );
      })}
    </nav>
  );
}
