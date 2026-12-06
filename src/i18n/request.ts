import { hasLocale } from "next-intl";
import { getRequestConfig } from "next-intl/server";
import { DEFAULT_TIME_ZONE } from "@/config/localize";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import { routing } from "./routing";

/**
 * Messages may say `{storeCount}` wherever the number of stores belongs
 * ("{storeCount} locations across Tasmania"). It is replaced here with the
 * number of active (visible) store locations, so no copy hard-codes it.
 */
const STORE_COUNT_PLACEHOLDER = "{storeCount}";

let lastKnownStoreCount: number | null = null;

async function getStoreCount(): Promise<number | null> {
  try {
    lastKnownStoreCount = (await getActiveStoreLocations()).length;
  } catch (error) {
    console.error("i18n: could not load the store count", error);
  }
  return lastKnownStoreCount;
}

function fillStoreCount(value: unknown, count: number | null): unknown {
  if (typeof value === "string") {
    if (!value.includes(STORE_COUNT_PLACEHOLDER)) return value;
    // With no count at all, drop the number rather than show a placeholder.
    return count === null
      ? value.replaceAll(`${STORE_COUNT_PLACEHOLDER} `, "").replaceAll(STORE_COUNT_PLACEHOLDER, "")
      : value.replaceAll(STORE_COUNT_PLACEHOLDER, String(count));
  }
  if (Array.isArray(value)) return value.map((item) => fillStoreCount(item, count));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, fillStoreCount(item, count)]),
    );
  }
  return value;
}

const filledMessages = new Map<string, unknown>();

export default getRequestConfig(async ({ requestLocale }) => {
  const requested = await requestLocale;
  const locale = hasLocale(routing.locales, requested)
    ? requested
    : routing.defaultLocale;

  const [rawMessages, storeCount] = await Promise.all([
    import(`../../messages/${locale}.json`).then((module) => module.default),
    getStoreCount(),
  ]);

  const cacheKey = `${locale}:${storeCount}`;
  let messages = filledMessages.get(cacheKey);
  if (!messages) {
    messages = fillStoreCount(rawMessages, storeCount);
    filledMessages.set(cacheKey, messages);
  }

  return {
    locale,
    timeZone: DEFAULT_TIME_ZONE,
    messages: messages as typeof rawMessages,
  };
});
