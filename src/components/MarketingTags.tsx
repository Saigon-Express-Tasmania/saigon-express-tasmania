"use client";

import Script from "next/script";
import { useEffect, useState } from "react";
import { ENV } from "@/config/env";
import {
  MARKETING_TAGS_READY_EVENT,
  applyMarketingConsent,
} from "@/lib/analytics";
import {
  COOKIE_CONSENT_CHANGE_EVENT,
  getCookieConsent,
  type CookieConsentStatus,
} from "@/lib/cookie-consent";

/** Only well-formed IDs reach the inline script below. */
function validId(value: string, pattern: RegExp): string | null {
  const trimmed = value.trim();
  return pattern.test(trimmed) ? trimmed : null;
}

const GA_ID = validId(ENV.gaMeasurementId, /^G-[A-Z0-9]+$/i);
const GOOGLE_ADS_ID = validId(ENV.googleAdsId, /^AW-\d+$/i);
const META_PIXEL_ID = validId(ENV.metaPixelId, /^\d+$/);

const GTAG_IDS = [GA_ID, GOOGLE_ADS_ID].filter((id): id is string => id !== null);

/**
 * One inline script defines both `gtag` and `fbq` and then announces them, so
 * events queued in `lib/analytics.ts` reach every tag (see `whenTagsReady`).
 */
const INIT_SCRIPT = [
  GTAG_IDS.length > 0
    ? `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;` +
      // The tags only load after "Accept all", so consent is granted here.
      `gtag('consent','default',{ad_storage:'granted',ad_user_data:'granted',ad_personalization:'granted',analytics_storage:'granted'});` +
      `gtag('js',new Date());` +
      GTAG_IDS.map((id) => `gtag('config','${id}');`).join("")
    : "",
  META_PIXEL_ID
    ? `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');` +
      `fbq('init','${META_PIXEL_ID}');fbq('track','PageView');`
    : "",
  `window.dispatchEvent(new Event('${MARKETING_TAGS_READY_EVENT}'));`,
].join("");

/**
 * Google Analytics 4, Google Ads and the Meta Pixel.
 *
 * - Nothing loads until the visitor chooses "Accept all" in the cookie banner.
 * - Each tag is optional: it loads only when its ID is set in the environment
 *   (`NEXT_PUBLIC_GA_MEASUREMENT_ID`, `NEXT_PUBLIC_GOOGLE_ADS_ID`,
 *   `NEXT_PUBLIC_META_PIXEL_ID`).
 * - Page views on client-side navigation are picked up by the tags themselves
 *   (GA4 enhanced measurement and the Pixel both watch the History API).
 * - Conversion events are sent from `lib/analytics.ts`.
 */
export default function MarketingTags() {
  // Sticky: once loaded, the scripts stay on the page. A later "Essential
  // only" reaches them through `applyMarketingConsent` instead.
  const [active, setActive] = useState(false);

  useEffect(() => {
    const apply = (status: CookieConsentStatus | null) => {
      if (status === "accepted") setActive(true);
      // No-op until the tags exist; afterwards it grants or revokes consent.
      if (status) applyMarketingConsent(status === "accepted");
    };

    apply(getCookieConsent());

    const onConsentChange = (event: Event) => {
      apply((event as CustomEvent<CookieConsentStatus>).detail);
    };

    window.addEventListener(COOKIE_CONSENT_CHANGE_EVENT, onConsentChange);
    return () => {
      window.removeEventListener(COOKIE_CONSENT_CHANGE_EVENT, onConsentChange);
    };
  }, []);

  const hasTags = GTAG_IDS.length > 0 || META_PIXEL_ID !== null;
  if (!hasTags || !active) {
    return null;
  }

  return (
    <>
      <Script id="marketing-tags-init" strategy="afterInteractive">
        {INIT_SCRIPT}
      </Script>
      {GTAG_IDS.length > 0 ? (
        <Script
          id="gtag-js"
          src={`https://www.googletagmanager.com/gtag/js?id=${GTAG_IDS[0]}`}
          strategy="afterInteractive"
        />
      ) : null}
    </>
  );
}
