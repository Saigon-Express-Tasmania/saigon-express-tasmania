/**
 * Google Ads API (REST v26): search volumes and keyword ideas, the same data as Keyword Planner.
 *
 * Needs GOOGLE_SERVICE_ACCOUNT_FILE and GOOGLE_ADS_CUSTOMER_ID (and GOOGLE_ADS_LOGIN_CUSTOMER_ID when the
 * account is reached through a manager account). The Google Cloud project needs Basic access to the Google
 * Ads API: the lower Explorer level has no keyword planning. Setup: docs/seo/README.md.
 */

import { ADS_SCOPE, googleRequest, readServiceAccount } from "./google-auth.mjs";

const API = "https://googleads.googleapis.com/v26";
// Keyword planning allows one request a second per account.
const GAP_MS = 1_100;
export const MAX_IDEA_SEEDS = 20;
const MAX_KEYWORDS = 10_000;

const MONTHS = [
  "JANUARY",
  "FEBRUARY",
  "MARCH",
  "APRIL",
  "MAY",
  "JUNE",
  "JULY",
  "AUGUST",
  "SEPTEMBER",
  "OCTOBER",
  "NOVEMBER",
  "DECEMBER",
];

const digits = (value) => (value ?? "").replace(/[^\d]/g, "");
const micros = (value) => (value == null ? "" : (Number(value) / 1_000_000).toFixed(2));
const titleCase = (value) => (value ? value[0] + value.slice(1).toLowerCase() : "");

/** null when Google Ads is not set up, otherwise a client with the calls below. */
export function googleAdsClient(env = process.env, { root, gapMs = GAP_MS } = {}) {
  const customer = digits(env.GOOGLE_ADS_CUSTOMER_ID);
  if (!customer || !env.GOOGLE_SERVICE_ACCOUNT_FILE) return null;
  const account = readServiceAccount(env, root);
  const manager = digits(env.GOOGLE_ADS_LOGIN_CUSTOMER_ID);
  const headers = manager ? { "login-customer-id": manager } : {};
  let nextCall = 0;

  async function call(path, body) {
    const wait = nextCall - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    try {
      return await googleRequest(account, ADS_SCOPE, `${API}/${path}`, { body, headers });
    } finally {
      nextCall = Date.now() + gapMs;
    }
  }

  return {
    /** The location's resource name, e.g. "Tasmania" → "geoTargetConstants/…", looked up by name. */
    async location(name) {
      const data = await call("geoTargetConstants:suggest", {
        locale: "en",
        countryCode: "AU",
        locationNames: { names: [name] },
      });
      const [match] = (data.geoTargetConstantSuggestions ?? [])
        .filter((s) => s.geoTargetConstant.name === name && s.geoTargetConstant.status === "ENABLED")
        // A suburb or electorate can share the name: the state or country reaches the most people.
        .sort((a, b) => Number(b.reach ?? 0) - Number(a.reach ?? 0));
      if (!match) throw new Error(`Google Ads does not know the location "${name}".`);
      return match.geoTargetConstant.resourceName;
    },

    /** The account's currency: bids are only comparable with the CSV's AUD columns when it is AUD. */
    async currency() {
      const data = await call(`customers/${customer}/googleAds:search`, {
        query: "SELECT customer.currency_code FROM customer LIMIT 1",
      });
      return data.results?.[0]?.customer?.currencyCode ?? "";
    },

    /** Search volumes for keywords we already have. */
    async volumes(keywords, location) {
      const results = [];
      for (let i = 0; i < keywords.length; i += MAX_KEYWORDS) {
        const data = await call(`customers/${customer}:generateKeywordHistoricalMetrics`, {
          keywords: keywords.slice(i, i + MAX_KEYWORDS),
          geoTargetConstants: [location],
          keywordPlanNetwork: "GOOGLE_SEARCH",
        });
        results.push(...(data.results ?? []).map((r) => toMetrics(r, r.keywordMetrics)));
      }
      return results;
    },

    /** Related searches, from our website (`site`) or from up to 20 of our keywords. */
    async ideas({ site, keywords, location, limit = 1000 }) {
      const data = await call(`customers/${customer}:generateKeywordIdeas`, {
        ...(site ? { siteSeed: { site } } : { keywordSeed: { keywords: keywords.slice(0, MAX_IDEA_SEEDS) } }),
        geoTargetConstants: [location],
        keywordPlanNetwork: "GOOGLE_SEARCH",
        historicalMetricsOptions: { yearMonthRange: lastMonths(16) },
        pageSize: limit,
      });
      return (data.results ?? []).map((r) => toMetrics(r, r.keywordIdeaMetrics));
    },
  };
}

function toMetrics(result, metrics = {}) {
  const known = (result.closeVariants ?? []).filter((v) => v !== result.text);
  const competition = ["LOW", "MEDIUM", "HIGH"].includes(metrics.competition) ? titleCase(metrics.competition) : "";
  return {
    keyword: result.text,
    // Google merges close variants ("roll" / "rolls") and answers with one of them.
    variants: known,
    volume: metrics.avgMonthlySearches == null ? "" : String(Number(metrics.avgMonthlySearches)),
    competition,
    bidLow: micros(metrics.lowTopOfPageBidMicros),
    bidHigh: micros(metrics.highTopOfPageBidMicros),
    months: (metrics.monthlySearchVolumes ?? [])
      .filter((m) => m.monthlySearches != null && MONTHS.includes(m.month))
      .map((m) => ({
        month: `${m.year}-${String(MONTHS.indexOf(m.month) + 1).padStart(2, "0")}`,
        searches: Number(m.monthlySearches),
      }))
      .sort((a, b) => a.month.localeCompare(b.month)),
  };
}

/** The `count` months before this one. Google returns the part it has figures for. */
function lastMonths(count, today = new Date()) {
  const month = (offset) => {
    const d = new Date(today.getFullYear(), today.getMonth() - offset, 1);
    return { year: String(d.getFullYear()), month: MONTHS[d.getMonth()] };
  };
  return { start: month(count), end: month(1) };
}

/** Percent change from `before` to `now`; null when there is nothing to compare with. */
export function percentChange(now, before) {
  return before > 0 ? Math.round(((now - before) / before) * 100) : null;
}

/**
 * How a keyword moves: its latest month against the average of the three months before, and against the
 * same month a year earlier (which shows whether a rise is only the season).
 */
export function monthlyGrowth(months) {
  const latest = months.at(-1);
  if (!latest) return { latest: null, growth: null, growthYear: null };
  const before = months.slice(-4, -1);
  const average = before.reduce((sum, m) => sum + m.searches, 0) / (before.length || 1);
  const [year, month] = latest.month.split("-");
  const lastYear = months.find((m) => m.month === `${Number(year) - 1}-${month}`);
  return {
    latest,
    growth: before.length === 3 ? percentChange(latest.searches, average) : null,
    growthYear: lastYear ? percentChange(latest.searches, lastYear.searches) : null,
  };
}
