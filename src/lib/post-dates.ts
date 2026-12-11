import { DEFAULT_TIME_ZONE } from "@/config/localize";

/**
 * "11 Dec 2026" (en) / "11 thg 12, 2026" (vi), in Hobart time. The time zone is
 * fixed so the server's HTML (UTC on Netlify) and the browser show the same
 * day: a post published at 9am in Hobart is still the day before in UTC.
 */
export function formatPostDate(
  iso: string | null | undefined,
  locale: string,
): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString(locale === "vi" ? "vi-VN" : "en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: DEFAULT_TIME_ZONE,
  });
}
