/**
 * Where orders come from (see src/lib/order-attribution.ts):
 *
 * - `/go/<campaign>/<page>` short links lead only to pages of this site.
 * - The UTM tags a visit lands with travel with a catering order, and only
 *   after "Accept all". The Facebook click id never leaves the browser.
 * - The GA4 and Meta Pixel purchase events still fire after a card payment.
 *
 * Nothing is ordered: the test answers the order functions itself.
 */
import { loadEnvConfig } from "@next/env";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

loadEnvConfig(process.cwd(), true);

const CAMPAIGN = "e2e-attribution-test";
const TAGS = `utm_source=facebook&utm_medium=social&utm_campaign=${CAMPAIGN}`;
const CLICK_ID = "IwAR0e2eTestClickId";
const STORAGE_KEY = "saigon-visit-attribution";

function toPath(url: URL): string {
  return `${url.pathname}${url.search}`;
}

// ---------------------------------------------------------------------------
// /go/ short links
// ---------------------------------------------------------------------------

/**
 * Follows a link one hop at a time, checking every hop stays on this site.
 * Returns where the `/go/` route sends the visitor, or the status of the
 * first answer that is not a redirect.
 */
async function followLink(
  request: APIRequestContext,
  baseURL: string,
  path: string,
): Promise<{ target: string } | { status: number }> {
  const origin = new URL(baseURL).origin;
  let current = new URL(path, origin);
  for (let hop = 0; hop < 5; hop += 1) {
    const response = await request.get(toPath(current), { maxRedirects: 0 });
    const location = response.headers().location;
    if (!location) return { status: response.status() };
    const next = new URL(location, current);
    expect(next.origin, `${path} must stay on this site`).toBe(origin);
    if (!next.pathname.includes("/go/")) {
      expect(response.status(), path).toBe(302);
      expect(response.headers()["cache-control"], path).toContain("no-store");
      return { target: toPath(next) };
    }
    // Next.js tidies the path first (`//` → `/`, 308).
    current = next;
  }
  throw new Error(`${path}: too many redirects`);
}

async function followGoLink(
  request: APIRequestContext,
  baseURL: string,
  path: string,
): Promise<string> {
  const result = await followLink(request, baseURL, path);
  expect(result, `${path} should redirect`).toHaveProperty("target");
  return (result as { target: string }).target;
}

async function sitemapPaths(request: APIRequestContext): Promise<string[]> {
  const xml = await (await request.get("/sitemap.xml")).text();
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) =>
    toPath(new URL(loc.replace(/&amp;/g, "&"))),
  );
}

test.describe("/go/ short links", () => {
  test("lead to the page with the campaign's tags", async ({ request, baseURL }) => {
    const paths = await sitemapPaths(request);
    const cateringItem = paths.find((path) => /^\/catering\/[^/?]+$/.test(path));
    const article = paths.find((path) => /^\/news\/[^/?]+$/.test(path));
    expect(cateringItem, "a catering item in the sitemap").toBeTruthy();

    const cases: Array<[string, string]> = [
      [`/go/${CAMPAIGN}`, `/?${TAGS}`],
      [`/vi/go/${CAMPAIGN}`, `/vi?${TAGS}`],
      [`/go/${CAMPAIGN}/catering`, `/catering?${TAGS}`],
      [`/go/${CAMPAIGN}${cateringItem}`, `${cateringItem}?${TAGS}`],
      [`/vi/go/${CAMPAIGN}${cateringItem}`, `/vi${cateringItem}?${TAGS}`],
    ];
    if (article) {
      // Articles are English only.
      cases.push([`/vi/go/${CAMPAIGN}${article}`, `${article}?${TAGS}`]);
    }

    for (const [link, target] of cases) {
      expect(await followGoLink(request, baseURL!, link), link).toBe(target);
    }
  });

  test("a page that is gone leads to the nearest page above it", async ({ request, baseURL }) => {
    const cases: Array<[string, string]> = [
      [`/go/${CAMPAIGN}/catering/999999999`, `/catering?${TAGS}`],
      [`/go/${CAMPAIGN}/menu/no-such-dish/extra`, `/menu?${TAGS}`],
      // Real pages, but not in the sitemap.
      [`/go/${CAMPAIGN}/member`, `/?${TAGS}`],
      [`/go/${CAMPAIGN}/checkout`, `/?${TAGS}`],
    ];
    for (const [link, target] of cases) {
      expect(await followGoLink(request, baseURL!, link), link).toBe(target);
    }
  });

  test("never lead off the site", async ({ request, baseURL }) => {
    // Host names without a dot reach the route and land on the home page.
    for (const link of [
      `/go/${CAMPAIGN}//evil`,
      `/go/${CAMPAIGN}/%2F%2Fevil`,
      `/go/${CAMPAIGN}/%5C%5Cevil`,
      `/go/${CAMPAIGN}/https:%2F%2Fevil`,
      `/go/${CAMPAIGN}/https%3A%2F%2Fevil%2Fcatering`,
      `/go/${CAMPAIGN}/%0d%0aLocation:%20https:%2F%2Fevil`,
    ]) {
      expect(await followGoLink(request, baseURL!, link), link).toBe(`/?${TAGS}`);
    }
    // A path with a dot looks like a file, so the locale middleware (and the
    // route) never sees it: a 404, never a redirect off the site.
    for (const link of [
      `/go/${CAMPAIGN}//evil.example`,
      `/go/${CAMPAIGN}/%2F%2Fevil.example`,
      `/go/${CAMPAIGN}/https:%2F%2Fevil.example`,
      `/go/${CAMPAIGN}/..%2F..%2Fevil`,
    ]) {
      const result = await followLink(request, baseURL!, link);
      expect(
        "target" in result ? result.target : result.status,
        link,
      ).toBe("target" in result ? `/?${TAGS}` : 404);
    }
  });

  test("a campaign that is not a draft name is left out", async ({ request, baseURL }) => {
    const plainTags = "utm_source=facebook&utm_medium=social";
    for (const campaign of ["has%20space", "x".repeat(101), "%3Cscript%3E", "a~b"]) {
      const link = `/go/${campaign}/catering`;
      expect(await followGoLink(request, baseURL!, link), link).toBe(`/catering?${plainTags}`);
    }
    // With a dot it is not a link to a page at all (see above).
    expect(await followLink(request, baseURL!, "/go/a.b/catering")).toEqual({ status: 404 });
  });
});

// ---------------------------------------------------------------------------
// Tags from the landing page, sent with an order
// ---------------------------------------------------------------------------

type CateringProduct = { id: number; name: string; unit_price: string | null };

/** A catering item with a fixed price, as e2e/orders/catering-order.spec.ts picks it. */
async function paidCateringItem(): Promise<CateringProduct | undefined> {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    { auth: { persistSession: false } },
  );
  const { data, error } = await supabase
    .from("products")
    .select("id, name, unit_price")
    .eq("product_type", "catering")
    .eq("is_available", true)
    .eq("is_published", true)
    .order("sort_order")
    .order("id");
  if (error) throw new Error(error.message);
  return ((data ?? []) as CateringProduct[]).find((item) => Boolean(item.unit_price?.trim()));
}

/** Answers the order functions in their place and returns what the website sent. */
async function holdOrderRequests(page: Page): Promise<Array<Record<string, unknown>>> {
  const sent: Array<Record<string, unknown>> = [];
  await page.route(/\/functions\/v1\/(checkout|catering-order)(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.continue();
      return;
    }
    sent.push(request.postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      status: 400,
      json: { error: "Stopped by the test: no order is placed." },
      headers: { "Access-Control-Allow-Origin": "*" },
    });
  });
  return sent;
}

/** The orders test's guest, picking up so no suburb is needed. */
async function sendCateringOrder(page: Page): Promise<void> {
  const options = page.locator("#catering-item-customise-fields");
  if ((await options.count()) > 0) {
    await options.getByRole("button").first().click();
  }
  await page.getByRole("button", { name: /Add to order/ }).click();
  await page.getByRole("button", { name: "Review order" }).click();

  await page.getByLabel("Your name").fill("Attribution Test");
  await page.getByLabel("Email").fill("attribution-test@example.com");
  await page.getByLabel("Phone").fill("0400 000 000");
  const now = new Date();
  const eventDay = new Date(now.getFullYear(), now.getMonth() + 1, 15);
  const iso = [
    eventDay.getFullYear(),
    String(eventDay.getMonth() + 1).padStart(2, "0"),
    String(eventDay.getDate()).padStart(2, "0"),
  ].join("-");
  const field = (label: string) => page.locator("label").filter({ hasText: label });
  await field("Event date").getByRole("button").click();
  await page.getByRole("button", { name: /Go to the Next Month/ }).click();
  await page.locator(`td[data-day="${iso}"]:not([data-outside]) button`).click();

  await field("How do you want to receive your order?").getByRole("combobox").click();
  await page.getByRole("option", { name: "Pick up at a store" }).click();
  await field("Pickup store").getByRole("button").first().click();
  await page.getByLabel("Legal name").fill("Attribution Test");
  await page.getByLabel("Street address").fill("1 Test Street");
  await page.getByLabel("City").fill("Hobart");
  await page.getByLabel("Postal code").fill("7000");

  const payButton = page.getByRole("button", { name: /Proceed to Checkout/ });
  await expect(payButton).toBeEnabled();
  await payButton.click();
}

async function storedAttribution(page: Page): Promise<string | null> {
  return page.evaluate((key) => window.sessionStorage.getItem(key), STORAGE_KEY);
}

test.describe("tags from the landing page", () => {
  test.describe.configure({ timeout: 180_000 });

  test("travel with a catering order after Accept all, without the click id", async ({ page }) => {
    const item = await paidCateringItem();
    test.skip(!item, "No paid catering item on the menu.");
    const sent = await holdOrderRequests(page);

    await page.goto(`/catering/${item!.id}?${TAGS}&fbclid=${CLICK_ID}`);
    const accept = page.getByRole("button", { name: "Accept all" });
    await expect(accept).toBeVisible();
    // Held in memory only until the visitor chooses.
    expect(await storedAttribution(page)).toBeNull();
    // On desktop widths the floating Messenger button covers the right part
    // of "Accept all" (FloatingWidgets, z-50 over the banner's z-40), so
    // click its left edge, as a visitor who gets it right does.
    await accept.click({ position: { x: 12, y: 12 } });
    await expect.poll(() => storedAttribution(page)).not.toBeNull();

    // A second tagged landing in the same visit does not replace the first.
    await page.goto(`/catering/${item!.id}?utm_source=instagram&utm_campaign=other`);
    await sendCateringOrder(page);

    await expect.poll(() => sent.length, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(sent[0].attribution).toEqual({
      utmSource: "facebook",
      utmMedium: "social",
      utmCampaign: CAMPAIGN,
      fbclidPresent: true,
    });
    expect(JSON.stringify(sent[0])).not.toContain(CLICK_ID);
    expect(await storedAttribution(page)).not.toContain(CLICK_ID);
  });

  test("stay in the browser with Essential only", async ({ page }) => {
    const item = await paidCateringItem();
    test.skip(!item, "No paid catering item on the menu.");
    const sent = await holdOrderRequests(page);

    await page.goto(`/catering/${item!.id}?${TAGS}&fbclid=${CLICK_ID}`);
    await page.getByRole("button", { name: "Essential only" }).click();
    expect(await storedAttribution(page)).toBeNull();
    await sendCateringOrder(page);

    await expect.poll(() => sent.length, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(sent[0]).not.toHaveProperty("attribution");
    expect(await storedAttribution(page)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// GA4 and Meta Pixel purchase events
// ---------------------------------------------------------------------------

test("a card payment still reports the purchase to GA4 and the Meta Pixel", async ({ page }) => {
  const sessionId = "cs_test_e2e_attribution";
  // Stand-ins for the tags, which load only with an ID and "Accept all".
  await page.addInitScript(() => {
    const calls: unknown[][] = [];
    const tagWindow = window as unknown as Record<string, unknown>;
    tagWindow.__tagCalls = calls;
    tagWindow.gtag = (...args: unknown[]) => calls.push(["gtag", ...args]);
    tagWindow.fbq = (...args: unknown[]) => calls.push(["fbq", ...args]);
    // What views/Checkout.tsx keeps before it sends the customer to Stripe.
    window.sessionStorage.setItem(
      "saigon-pending-purchase",
      JSON.stringify({
        items: [{ id: 1, name: "Test roll", price: 12.5, quantity: 2 }],
        channel: "menu",
        value: 25,
      }),
    );
  });
  await page.route(/\/functions\/v1\/order-tracking-token/, (route) =>
    route.fulfill({ json: { trackingToken: null }, headers: { "Access-Control-Allow-Origin": "*" } }),
  );

  await page.goto(`/checkout/success?sessionId=${sessionId}`);

  const calls = () =>
    page.evaluate(() => (window as unknown as { __tagCalls: unknown[][] }).__tagCalls);
  await expect.poll(async () => (await calls()).length).toBeGreaterThan(0);
  const made = await calls();

  const gaPurchase = made.find((call) => call[0] === "gtag" && call[2] === "purchase");
  expect(gaPurchase?.[3]).toMatchObject({
    transaction_id: sessionId,
    value: 25,
    currency: "AUD",
  });
  const metaPurchase = made.find((call) => call[0] === "fbq" && call[2] === "Purchase");
  expect(metaPurchase?.[3]).toMatchObject({ value: 25, currency: "AUD", num_items: 2 });
  expect(metaPurchase?.[4]).toEqual({ eventID: `purchase-${sessionId}` });
  // Reported once.
  expect(made.filter((call) => call[2] === "purchase")).toHaveLength(1);
});
