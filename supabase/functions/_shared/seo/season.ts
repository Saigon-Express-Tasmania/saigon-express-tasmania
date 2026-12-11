/**
 * Dates, seasons and upcoming occasions in Hobart, for the blog generators' prompts.
 *
 * Every date is worked out in the Australia/Hobart time zone, whatever the machine's own zone is.
 * Runtime-neutral (browser, Deno, Node).
 */

export const HOBART_TIME_ZONE = "Australia/Hobart";

export type HobartDate = { year: number; month: number; day: number };

/** The calendar date in Hobart (month 1-12). */
export function hobartDate(date: Date = new Date()): HobartDate {
  const parts = new Intl.DateTimeFormat("en-AU", {
    timeZone: HOBART_TIME_ZONE,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get("year"), month: get("month"), day: get("day") };
}

/** "2026-12-10" in Hobart. */
export function hobartIsoDate(date: Date = new Date()): string {
  const d = hobartDate(date);
  return isoOf(d);
}

const isoOf = (d: HobartDate) =>
  `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

/** "Thursday 10 December 2026" in Hobart. */
export function hobartDateLabel(date: Date = new Date()): string {
  return date.toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: HOBART_TIME_ZONE,
  });
}

/** A calendar date (no time zone) as "Friday 25 December 2026". */
function calendarLabel(d: HobartDate): string {
  return new Date(Date.UTC(d.year, d.month - 1, d.day, 12)).toLocaleDateString("en-AU", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

export type Season = "summer" | "autumn" | "winter" | "spring";

export function seasonOfMonth(month: number): Season {
  if (month === 12 || month <= 2) return "summer";
  if (month <= 5) return "autumn";
  if (month <= 8) return "winter";
  return "spring";
}

/** Lunar New Year (Tết in Vietnam). Vietnam's date can differ by a day in rare years: check with research. */
export const LUNAR_NEW_YEAR: Record<number, string> = {
  2026: "2026-02-17",
  2027: "2027-02-06",
  2028: "2028-01-26",
  2029: "2029-02-13",
  2030: "2030-02-03",
  2031: "2031-01-23",
  2032: "2032-02-11",
  2033: "2033-01-31",
  2034: "2034-02-19",
  2035: "2035-02-08",
};

/** Mid-Autumn Festival (Tết Trung Thu), the 15th day of the 8th lunar month. */
export const MID_AUTUMN: Record<number, string> = {
  2026: "2026-09-25",
  2027: "2027-09-15",
  2028: "2028-10-03",
  2029: "2029-09-22",
  2030: "2030-09-12",
};

/** Easter Sunday (Gregorian, anonymous algorithm). */
export function easterSunday(year: number): HobartDate {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return { year, month, day };
}

/** The nth Sunday of a month (n = 1 for the first). */
function nthSunday(year: number, month: number, n: number): HobartDate {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const day = 1 + ((7 - first) % 7) + (n - 1) * 7;
  return { year, month, day };
}

const parseIso = (iso: string): HobartDate => {
  const [year, month, day] = iso.split("-").map(Number);
  return { year, month, day };
};

export type Occasion = { name: string; date: string; label: string; daysAway: number };

/** Occasions food posts can tie in with, in the next `withinDays` days, soonest first. */
export function upcomingOccasions(now: Date = new Date(), withinDays = 75): Occasion[] {
  const today = hobartDate(now);
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);
  const found: Occasion[] = [];
  const add = (name: string, d: HobartDate | null) => {
    if (!d) return;
    const daysAway = Math.round((Date.UTC(d.year, d.month - 1, d.day) - todayUtc) / 86_400_000);
    if (daysAway < 0 || daysAway > withinDays) return;
    found.push({ name, date: isoOf(d), label: calendarLabel(d), daysAway });
  };
  for (const year of [today.year, today.year + 1]) {
    add("Australia Day", { year, month: 1, day: 26 });
    add("Lunar New Year / Tết", LUNAR_NEW_YEAR[year] ? parseIso(LUNAR_NEW_YEAR[year]) : null);
    add("Valentine's Day", { year, month: 2, day: 14 });
    add("Easter Sunday", easterSunday(year));
    add("Mother's Day", nthSunday(year, 5, 2));
    add("Father's Day", nthSunday(year, 9, 1));
    add("Mid-Autumn Festival (Tết Trung Thu)", MID_AUTUMN[year] ? parseIso(MID_AUTUMN[year]) : null);
    add("Christmas Day", { year, month: 12, day: 25 });
    add("New Year's Eve", { year, month: 12, day: 31 });
  }
  return found.sort((a, b) => a.daysAway - b.daysAway);
}

/**
 * One paragraph for a prompt: the season, what is coming up (with real dates), and seasonal angles.
 * "It is summer in Tasmania (southern hemisphere). Coming up: Christmas Day (Friday 25 December 2026, in 15 days); …"
 */
export function seasonNote(now: Date = new Date()): string {
  const { month } = hobartDate(now);
  const season = seasonOfMonth(month);
  const occasions = upcomingOccasions(now).map((o) => `${o.name} (${o.label}, in ${o.daysAway} days)`);
  const angles: string[] = [];
  if (month >= 11 || month === 1) angles.push("end-of-year parties and catering");
  if (month === 12 || month === 1) angles.push("summer food events on the Hobart waterfront (check names and dates with research)");
  if (month >= 6 && month <= 8) angles.push("cold weather: soups and noodle bowls are in demand");
  if (month >= 3 && month <= 5) angles.push("autumn produce and cooler-weather comfort food");
  if (month >= 9 && month <= 11) angles.push("spring produce, picnics and outdoor eating");
  const parts = [`It is ${season} in Tasmania (southern hemisphere).`];
  if (occasions.length) parts.push(`Coming up: ${occasions.join("; ")}.`);
  if (angles.length) parts.push(`Seasonal angles: ${angles.join("; ")}.`);
  return parts.join(" ");
}
