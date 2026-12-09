"use client";

import Link from "@/components/link";
import {
  COOKIE_BANNER_HEIGHT_VAR,
  COOKIE_CONSENT_OPEN_EVENT,
  getCookieConsent,
  setCookieConsent,
  type CookieConsentStatus,
} from "@/lib/cookie-consent";
import { useTranslations } from "next-intl";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

export default function CookieConsent() {
  const t = useTranslations("CookieConsent");
  const [consent, setConsent] = useState<CookieConsentStatus | null>(null);
  const [ready, setReady] = useState(false);
  const [reopened, setReopened] = useState(false);
  const bannerRef = useRef<HTMLDivElement>(null);
  const visible = ready && (consent === null || reopened);

  useEffect(() => {
    setConsent(getCookieConsent());
    setReady(true);

    const onOpen = () => setReopened(true);
    window.addEventListener(COOKIE_CONSENT_OPEN_EVENT, onOpen);
    return () => {
      window.removeEventListener(COOKIE_CONSENT_OPEN_EVENT, onOpen);
    };
  }, []);

  // Publish the banner's height so the floating buttons (FloatingWidgets)
  // move above it rather than covering "Accept all". A layout effect, so they
  // move before the banner is first painted.
  useLayoutEffect(() => {
    const banner = bannerRef.current;
    if (!visible || !banner) return;

    const root = document.documentElement;
    const update = () => {
      root.style.setProperty(
        COOKIE_BANNER_HEIGHT_VAR,
        `${Math.ceil(banner.getBoundingClientRect().height)}px`,
      );
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(banner);
    return () => {
      observer.disconnect();
      root.style.removeProperty(COOKIE_BANNER_HEIGHT_VAR);
    };
  }, [visible]);

  if (!visible) {
    return null;
  }

  const handleChoice = (status: CookieConsentStatus) => {
    setCookieConsent(status);
    setConsent(status);
    setReopened(false);
  };

  return (
    <div
      ref={bannerRef}
      role="dialog"
      aria-live="polite"
      aria-label={t("ariaLabel")}
      className="fixed inset-x-0 bottom-0 z-40 border-t border-stone-200 bg-white/95 px-4 py-3 shadow-[0_-4px_24px_rgba(0,0,0,0.08)] backdrop-blur"
    >
      <div className="mx-auto flex max-w-[1280px] flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm leading-relaxed text-stone-600">
          {t("message")}{" "}
          <Link
            href="/privacy-policy"
            className="font-medium text-red-700 underline underline-offset-2 hover:text-red-800"
          >
            {t("privacyPolicy")}
          </Link>
          .
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={() => handleChoice("rejected")}
            className="rounded-lg border border-stone-300 px-4 py-2 text-sm font-medium text-stone-700 transition-colors hover:bg-stone-50"
          >
            {t("essentialOnly")}
          </button>
          <button
            type="button"
            onClick={() => handleChoice("accepted")}
            className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-red-800"
          >
            {t("accept")}
          </button>
        </div>
      </div>
    </div>
  );
}
