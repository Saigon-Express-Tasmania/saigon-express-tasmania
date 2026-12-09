"use client";

import { useEffect } from "react";
import {
  COOKIE_CONSENT_CHANGE_EVENT,
  type CookieConsentStatus,
} from "@/lib/cookie-consent";
import {
  applyAttributionConsent,
  captureVisitAttribution,
} from "@/lib/order-attribution";

/**
 * Notes the UTM tags of the page a visitor lands on, for their catering and
 * wholesale orders (see `lib/order-attribution.ts`). Mounted once in the root
 * layout, so client-side navigation does not run it again.
 */
export default function VisitAttribution() {
  useEffect(() => {
    captureVisitAttribution(window.location.search);

    const onConsentChange = (event: Event) => {
      applyAttributionConsent((event as CustomEvent<CookieConsentStatus>).detail);
    };
    window.addEventListener(COOKIE_CONSENT_CHANGE_EVENT, onConsentChange);
    return () => {
      window.removeEventListener(COOKIE_CONSENT_CHANGE_EVENT, onConsentChange);
    };
  }, []);

  return null;
}
