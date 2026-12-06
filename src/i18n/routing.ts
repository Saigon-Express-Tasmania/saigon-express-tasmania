import { defineRouting } from "next-intl/routing";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "@/config/localize";

export const routing = defineRouting({
  locales: [...SUPPORTED_LOCALES],
  defaultLocale: DEFAULT_LOCALE,
  localePrefix: "as-needed",
  // The language comes only from the URL path (`/…` = en, `/vi/…` = vi):
  // never from the browser's Accept-Language header or a remembered choice.
  localeDetection: false,
  localeCookie: false,
});
