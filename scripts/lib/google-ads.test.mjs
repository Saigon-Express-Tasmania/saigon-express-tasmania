/**
 * Google Ads and Search Console (supabase/functions/_shared/seo/) with made-up answers:
 * node --test scripts/lib/google-ads.test.mjs
 * Nothing here reaches Google.
 */

import assert from "node:assert/strict";
import { createVerify, generateKeyPairSync } from "node:crypto";
import { afterEach, beforeEach, test } from "node:test";
import { seoSetupFrom } from "../../supabase/functions/_shared/seo/config.ts";
import { googleAdsClient, monthlyGrowth } from "../../supabase/functions/_shared/seo/google-ads.ts";
import { parseServiceAccount } from "../../supabase/functions/_shared/seo/google-auth.ts";
import { collectTrends } from "../../supabase/functions/_shared/seo/trend-sources.ts";

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const keyJson = JSON.stringify({
  type: "service_account",
  client_email: "robot@example.iam.gserviceaccount.com",
  private_key_id: "key-1",
  private_key: privateKey.export({ type: "pkcs8", format: "pem" }),
});
const account = parseServiceAccount(keyJson);
const ads = { account, customerId: "123-456-7890", loginCustomerId: "999-999-9999" };
// As the admin saves them: the key in ai_settings, the ids in the seo_config row.
const settings = {
  google_service_account: keyJson,
  seo_config: JSON.stringify({ googleAdsCustomerId: "123-456-7890", googleAdsLoginCustomerId: "999-999-9999" }),
};
const setup = seoSetupFrom((key) => settings[key]);

const realFetch = globalThis.fetch;
let calls;
let answers;

beforeEach(() => {
  calls = [];
  answers = [];
  globalThis.fetch = async (url, options = {}) => {
    const call = { url: String(url), headers: options.headers, body: options.body };
    if (typeof options.body === "string") call.body = JSON.parse(options.body);
    if (call.url === "https://oauth2.googleapis.com/token") {
      call.assertion = options.body.get("assertion");
      calls.push(call);
      return Response.json({ access_token: "token-1", expires_in: 3600 });
    }
    calls.push(call);
    const answer = answers.find(([part]) => call.url.includes(part));
    assert.ok(answer, `unexpected request: ${call.url}`);
    const [, body, status = 200] = answer;
    return Response.json(typeof body === "function" ? body(call) : body, { status });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
});

const month = (year, name, searches) => ({ year: String(year), month: name, monthlySearches: String(searches) });

test("is off until both settings are there", () => {
  assert.equal(googleAdsClient(null), null);
  assert.equal(googleAdsClient({ account: null, customerId: "1" }), null);
  assert.equal(googleAdsClient({ account, customerId: "" }), null);
});

test("signs in with the service account and asks for the figures", async () => {
  answers.push([
    ":generateKeywordHistoricalMetrics",
    {
      results: [
        {
          text: "rice paper rolls",
          closeVariants: ["rice paper roll"],
          keywordMetrics: {
            avgMonthlySearches: "320",
            competition: "MEDIUM",
            lowTopOfPageBidMicros: "450000",
            highTopOfPageBidMicros: "1234567",
          },
        },
        { text: "gravy large" },
      ],
    },
  ]);
  const client = googleAdsClient(ads, { gapMs: 0 });
  const [rolls, gravy] = await client.volumes(
    ["rice paper roll", "rice paper rolls", "gravy large"],
    "geoTargetConstants/1",
  );

  const [signIn, request] = calls;
  const [header, claims, signature] = signIn.assertion.split(".");
  assert.ok(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url"));
  assert.equal(JSON.parse(Buffer.from(header, "base64url")).kid, "key-1");
  assert.equal(JSON.parse(Buffer.from(claims, "base64url")).scope, "https://www.googleapis.com/auth/adwords");

  assert.equal(
    request.url,
    "https://googleads.googleapis.com/v26/customers/1234567890:generateKeywordHistoricalMetrics",
  );
  assert.equal(request.headers.Authorization, "Bearer token-1");
  assert.equal(request.headers["login-customer-id"], "9999999999");
  assert.equal(request.headers["developer-token"], undefined);
  assert.deepEqual(request.body.geoTargetConstants, ["geoTargetConstants/1"]);

  assert.deepEqual(rolls, {
    keyword: "rice paper rolls",
    variants: ["rice paper roll"],
    volume: "320",
    competition: "Medium",
    bidLow: "0.45",
    bidHigh: "1.23",
    months: [],
  });
  assert.equal(gravy.volume, "");
});

test("sends the developer token when there is one", async () => {
  answers.push([":generateKeywordHistoricalMetrics", { results: [] }]);
  await googleAdsClient({ ...ads, developerToken: "dev-token" }, { gapMs: 0 }).volumes(["pho"], "geoTargetConstants/1");
  assert.equal(calls.at(-1).headers["developer-token"], "dev-token");
});

test("picks the state, not a smaller place with the same name", async () => {
  const place = (id, name, reach) => ({
    reach,
    geoTargetConstant: { name, status: "ENABLED", resourceName: `geoTargetConstants/${id}` },
  });
  answers.push([
    "geoTargetConstants:suggest",
    {
      geoTargetConstantSuggestions: [
        place(1, "Tasmania", "900"),
        place(2, "Tasmania", "500000"),
        place(3, "Hobart", "9999999"),
      ],
    },
  ]);
  assert.equal(await googleAdsClient(ads, { gapMs: 0 }).location("Tasmania"), "geoTargetConstants/2");
});

test("passes on Google's own explanation of an error", async () => {
  answers.push([
    ":generateKeywordIdeas",
    {
      error: {
        message: "The caller does not have permission",
        details: [{ errors: [{ message: "Not approved for keyword planning." }] }],
      },
    },
    403,
  ]);
  await assert.rejects(
    googleAdsClient(ads, { gapMs: 0 }).ideas({ site: "example.com", location: "geoTargetConstants/1" }),
    /403: The caller does not have permission Not approved for keyword planning\./,
  );
});

test("compares the latest month with the three before and with last year", () => {
  const months = [
    { month: "2025-11", searches: 400 },
    { month: "2026-08", searches: 100 },
    { month: "2026-09", searches: 200 },
    { month: "2026-10", searches: 300 },
    { month: "2026-11", searches: 500 },
  ];
  assert.deepEqual(monthlyGrowth(months), { latest: months[4], growth: 150, growthYear: 25 });
  assert.deepEqual(monthlyGrowth([]), { latest: null, growth: null, growthYear: null });
  assert.equal(monthlyGrowth(months.slice(-2)).growth, null);
});

test("a source that fails or is not set up does not stop the others", async () => {
  answers.push(
    [
      "webmasters/v3/sites/sc-domain%3Asaigonexpress.com.au/searchAnalytics/query",
      (call) => ({
        // The second request is for the 28 days before.
        rows: [
          {
            keys: ["christmas catering hobart"],
            clicks: 4,
            impressions: calls.filter((c) => c.url === call.url).length === 1 ? 90 : 60,
            position: 6.04,
          },
        ],
      }),
    ],
    [
      "webmasters/v3/sites",
      {
        siteEntry: [
          { siteUrl: "https://saigonexpress.com.au/", permissionLevel: "siteFullUser" },
          { siteUrl: "sc-domain:saigonexpress.com.au", permissionLevel: "siteRestrictedUser" },
        ],
      },
    ],
    ["geoTargetConstants:suggest", { error: { message: "Broken" } }, 500],
  );
  const trends = await collectTrends({
    names: ["google_ads", "search_console", "youtube"],
    setup,
    seeds: ["pho"],
  });
  assert.equal(trends.sources.google_ads.status, "failed");
  assert.match(trends.sources.google_ads.message, /Broken/);
  assert.equal(trends.sources.youtube.status, "skipped");
  assert.deepEqual(trends.sources.search_console, { status: "ok", count: 1, message: "" });
  const [item] = trends.items;
  assert.equal(item.term, "christmas catering hobart");
  assert.equal(item.growth, 50);
  assert.equal(item.note, "4 clicks, position 6.0");
});

test("keyword ideas become trends, the fastest growing first", async () => {
  const idea = (text, average, searches) => ({
    text,
    keywordIdeaMetrics: {
      avgMonthlySearches: String(average),
      monthlySearchVolumes: [
        month(2026, "AUGUST", 100),
        month(2026, "SEPTEMBER", 100),
        month(2026, "OCTOBER", 100),
        month(2026, "NOVEMBER", searches),
      ],
    },
  });
  answers.push(
    [
      "geoTargetConstants:suggest",
      (call) => ({
        geoTargetConstantSuggestions: [
          {
            reach: "1",
            geoTargetConstant: {
              name: call.body.locationNames.names[0],
              status: "ENABLED",
              resourceName: `geoTargetConstants/${call.body.locationNames.names[0]}`,
            },
          },
        ],
      }),
    ],
    [
      ":generateKeywordIdeas",
      { results: [idea("pho", 1000, 110), idea("banh mi pizza", 900, 300), idea("rarely searched", 5, 900)] },
    ],
  );
  const trends = await collectTrends({ names: ["google_ads"], setup, seeds: ["pho"] });
  assert.equal(trends.sources.google_ads.message, "");
  assert.deepEqual(
    trends.items.map((i) => [i.region, i.term, i.growth]),
    [
      ["AU", "banh mi pizza", 200],
      ["AU", "pho", 10],
      ["AU-TAS", "banh mi pizza", 200],
      ["AU-TAS", "pho", 10],
    ],
  );
  const ideasCall = calls.find((c) => c.url.endsWith(":generateKeywordIdeas"));
  assert.deepEqual(ideasCall.body.siteSeed, { site: "saigonexpress.com.au" });
  const { start, end } = ideasCall.body.historicalMetricsOptions.yearMonthRange;
  assert.notDeepEqual(start, end);
});

test("a broken key is reported without its content", async () => {
  const broken = '{"private_key": "SECRET';
  assert.throws(
    () => parseServiceAccount(broken),
    (error) => /not readable JSON/.test(error.message) && !error.message.includes("SECRET"),
  );
  assert.throws(
    () => parseServiceAccount('{"private_key": "SECRET"}'),
    (error) => /not a service account key/.test(error.message) && !error.message.includes("SECRET"),
  );
  const trends = await collectTrends({
    names: ["search_console"],
    setup: seoSetupFrom((key) => ({ ...settings, google_service_account: broken })[key]),
    seeds: [],
  });
  assert.equal(trends.sources.search_console.status, "failed");
  assert.ok(!trends.sources.search_console.message.includes("SECRET"));
});
