/**
 * The ad platforms hear about catering and wholesale sales (src/lib/analytics.ts):
 *
 * - Opening the order review reports `begin_checkout` (GA4) / `InitiateCheckout`
 *   (Meta Pixel).
 * - A card payment reports `purchase` / `Purchase` when the customer comes back
 *   from Stripe, once per payment.
 * - A catering quote request is a lead (`generate_lead` / `Lead`): nothing is
 *   paid until the customer pays the quote.
 *
 * Nothing is ordered and nobody signs in: the test answers the order functions
 * and, for the wholesale member, Supabase itself. Stand-ins take the place of
 * the tags, which load only with an ID and "Accept all".
 */
import { loadEnvConfig } from "@next/env";
import { expect, test, type Page } from "@playwright/test";
import {
  addToCateringOrder,
  cateringMenu,
  fillCateringPickupDetails,
} from "./helpers/catering-order";

loadEnvConfig(process.cwd(), true);

const CORS = { "Access-Control-Allow-Origin": "*" };

test.describe.configure({ timeout: 180_000 });

// ---------------------------------------------------------------------------
// Tag stand-ins and the order functions
// ---------------------------------------------------------------------------

type TagCall = unknown[];

/** Records every `gtag` / `fbq` call, across the trip to "Stripe" and back. */
async function recordTagCalls(page: Page): Promise<TagCall[]> {
  const calls: TagCall[] = [];
  await page.exposeFunction("__recordTagCall", (call: TagCall) => {
    calls.push(call);
  });
  await page.addInitScript(() => {
    const tagWindow = window as unknown as Record<string, unknown> & {
      __recordTagCall: (call: unknown[]) => void;
    };
    tagWindow.gtag = (...args: unknown[]) => tagWindow.__recordTagCall(["gtag", ...args]);
    tagWindow.fbq = (...args: unknown[]) => tagWindow.__recordTagCall(["fbq", ...args]);
  });
  return calls;
}

/** The parameters of each GA4 event with this name. */
function gaEvents(calls: TagCall[], name: string): Array<Record<string, unknown>> {
  return calls
    .filter((call) => call[0] === "gtag" && call[1] === "event" && call[2] === name)
    .map((call) => call[3] as Record<string, unknown>);
}

/** The parameters and options of each Meta standard event with this name. */
function metaEvents(calls: TagCall[], name: string): TagCall[] {
  return calls
    .filter((call) => call[0] === "fbq" && call[1] === "track" && call[2] === name)
    .map((call) => call.slice(3));
}

/**
 * Answers the `checkout` function in its place: instead of Stripe's page, the
 * customer goes straight to the address Stripe sends a paid customer back to.
 * Returns what the website sent.
 */
async function payWithoutStripe(
  page: Page,
  successPath: string,
): Promise<Array<Record<string, unknown>>> {
  const sent: Array<Record<string, unknown>> = [];
  await page.route(/\/functions\/v1\/checkout(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.continue();
      return;
    }
    sent.push(request.postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      json: { url: new URL(successPath, request.headers().origin ?? page.url()).href },
      headers: CORS,
    });
  });
  return sent;
}

function grandTotalSent(body: Record<string, unknown> | undefined): number {
  const details = body?.financialDetails as { grand_total_inc_gst?: number } | undefined;
  expect(details?.grand_total_inc_gst, "the order total sent to checkout").toBeGreaterThan(0);
  return details!.grand_total_inc_gst!;
}

// ---------------------------------------------------------------------------
// Catering
// ---------------------------------------------------------------------------

test("a catering card payment reports begin_checkout and one purchase", async ({ page }) => {
  const { paidItem: item } = await cateringMenu();
  test.skip(!item, "No paid catering item on the menu.");
  const sessionId = "cs_test_e2e_catering_events";
  const successPath = `/catering/${item!.id}?checkout=success&sessionId=${sessionId}`;

  const calls = await recordTagCalls(page);
  const sent = await payWithoutStripe(page, successPath);
  // Back on the site, the guest's order is looked up; none is found.
  await page.route(/\/functions\/v1\/order-tracking-token/, (route) =>
    route.fulfill({ json: { trackingToken: null }, headers: CORS }),
  );

  await page.goto(`/catering/${item!.id}`);
  await page.getByRole("button", { name: "Essential only" }).click();
  await addToCateringOrder(page, item!);

  await expect.poll(() => gaEvents(calls, "begin_checkout").length).toBe(1);
  expect(gaEvents(calls, "begin_checkout")[0]).toMatchObject({
    currency: "AUD",
    items: [expect.objectContaining({ item_id: String(item!.id), item_list_name: "catering" })],
  });
  expect(metaEvents(calls, "InitiateCheckout")).toHaveLength(1);
  expect(gaEvents(calls, "purchase")).toHaveLength(0);

  await fillCateringPickupDetails(page);
  await page.getByRole("button", { name: /Proceed to Checkout/ }).click();

  await expect.poll(() => gaEvents(calls, "purchase").length, { timeout: 60_000 }).toBe(1);
  const total = grandTotalSent(sent[0]);
  expect(gaEvents(calls, "purchase")[0]).toMatchObject({
    transaction_id: sessionId,
    value: total,
    currency: "AUD",
    items: [expect.objectContaining({ item_id: String(item!.id), item_list_name: "catering" })],
  });
  const [metaPurchase] = metaEvents(calls, "Purchase");
  expect(metaPurchase[0]).toMatchObject({
    value: total,
    currency: "AUD",
    content_ids: [String(item!.id)],
  });
  expect(metaPurchase[1]).toEqual({ eventID: `purchase-${sessionId}` });
  expect(gaEvents(calls, "generate_lead")).toHaveLength(0);

  // Opening the return address again does not count the payment twice.
  const lookup = page.waitForRequest(/\/functions\/v1\/order-tracking-token/);
  await page.goto(successPath);
  await lookup;
  expect(gaEvents(calls, "purchase")).toHaveLength(1);
  expect(metaEvents(calls, "Purchase")).toHaveLength(1);
});

test("a catering quote request is a lead, not a purchase", async ({ page }) => {
  const { quoteItem: item } = await cateringMenu();
  test.skip(!item, "No quote catering item on the menu.");

  const calls = await recordTagCalls(page);
  const sent: Array<Record<string, unknown>> = [];
  await page.route(/\/functions\/v1\/catering-order(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.continue();
      return;
    }
    sent.push(request.postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      json: {
        orderId: 990001,
        trackingToken: "E2E-QUOTE-TOKEN",
        cancelToken: "e2e-cancel",
        invoiceNumber: "E2E-990001",
      },
      headers: CORS,
    });
  });

  await page.goto(`/catering/${item!.id}`);
  await page.getByRole("button", { name: "Essential only" }).click();
  await addToCateringOrder(page, item!);
  await expect.poll(() => gaEvents(calls, "begin_checkout").length).toBe(1);

  await fillCateringPickupDetails(page);
  await page.getByRole("button", { name: /Place order/ }).click();
  await expect(page.getByText("Order placed!")).toBeVisible();
  expect(sent).toHaveLength(1);

  await expect.poll(() => gaEvents(calls, "generate_lead").length).toBe(1);
  expect(gaEvents(calls, "generate_lead")[0]).toMatchObject({ lead_type: "catering" });
  expect(metaEvents(calls, "Lead")).toEqual([[{ content_category: "catering" }]]);
  expect(gaEvents(calls, "purchase")).toHaveLength(0);
  expect(metaEvents(calls, "Purchase")).toHaveLength(0);
});

// ---------------------------------------------------------------------------
// Wholesale (members only)
// ---------------------------------------------------------------------------

const MEMBER_ID = "00000000-0000-4000-8000-0000000e2e01";
const MEMBER_EMAIL = "wholesale-e2e@example.com";
/** Not on the real menu: the test answers everything that asks about it. */
const PRODUCT = { id: 990101, name: "E2E wholesale carton", unitPrice: 250, qty: 8 };

const MEMBER_PROFILE = {
  id: MEMBER_ID,
  email: MEMBER_EMAIL,
  display_name: "E2E Wholesale",
  first_name: "E2E",
  last_name: "Wholesale",
  phone: "0400 000 000",
  business_name: "E2E Test Pty Ltd",
  abn: null,
  address_line1: "1 Test Street",
  address_line2: null,
  city: "Hobart",
  suburb: "Hobart",
  state: "TAS",
  postal_code: "7000",
  shipping_dba_name: "E2E Test",
  shipping_address: "1 Test Street",
  shipping_city: "Hobart",
  shipping_state: "TAS",
  shipping_postal_code: "7000",
  shipping_country: "Australia",
  shipping_preferred_window: null,
  billing_legal_name: "E2E Test Pty Ltd",
  billing_tax_id: null,
  billing_address: "1 Test Street",
  billing_city: "Hobart",
  billing_state: "TAS",
  billing_postal_code: "7000",
  billing_country: "Australia",
  avatar_url: null,
};

function base64Url(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

/**
 * A wholesale member, signed in as far as the website can tell: a session in
 * the browser, and Supabase's answers about them given by the test. Requests
 * the test does not answer go to Supabase without the made-up token.
 */
async function signInAsWholesaleMember(page: Page): Promise<void> {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
  expect(supabaseUrl, "NEXT_PUBLIC_SUPABASE_URL").toBeTruthy();
  const storageKey = `sb-${new URL(supabaseUrl).hostname.split(".")[0]}-auth-token`;
  const expiresAt = Math.floor(Date.now() / 1000) + 3600;
  const user = {
    id: MEMBER_ID,
    aud: "authenticated",
    role: "authenticated",
    email: MEMBER_EMAIL,
    app_metadata: { provider: "email", user_role: "user", privileges: ["wholesale"] },
    user_metadata: {},
    created_at: "2026-01-01T00:00:00Z",
  };
  const accessToken = [
    base64Url({ alg: "HS256", typ: "JWT" }),
    base64Url({ sub: MEMBER_ID, role: "authenticated", aud: "authenticated", exp: expiresAt }),
    "e2e-not-signed",
  ].join(".");
  const session = {
    access_token: accessToken,
    token_type: "bearer",
    expires_in: 3600,
    expires_at: expiresAt,
    refresh_token: "e2e-refresh-token",
    user,
  };

  await page.addInitScript(
    ({ storageKey, session, cart }) => {
      window.localStorage.setItem(storageKey, JSON.stringify(session));
      window.localStorage.setItem("saigon-cookie-consent", "rejected");
      window.localStorage.setItem(
        "saigon-wholesale-cart",
        JSON.stringify({ state: { cart }, version: 0 }),
      );
    },
    {
      storageKey,
      session,
      cart: [
        {
          productId: PRODUCT.id,
          productName: PRODUCT.name,
          unitPrice: PRODUCT.unitPrice,
          qty: PRODUCT.qty,
          imageUrl: null,
          gstFree: false,
          addedAt: Date.now(),
        },
      ],
    },
  );

  await page.route(`${supabaseUrl}/auth/v1/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/user")) return route.fulfill({ json: user, headers: CORS });
    if (path.endsWith("/token")) return route.fulfill({ json: session, headers: CORS });
    return route.fulfill({ status: 204, headers: CORS });
  });

  await page.route(`${supabaseUrl}/rest/v1/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/rest\/v1\//, "");
    if (path === "user_profiles") {
      return route.fulfill({ json: [MEMBER_PROFILE], headers: CORS });
    }
    if (path === "user_metadata") {
      return route.fulfill({
        json: [{ user_role: "user", privileges: ["personal", "wholesale"] }],
        headers: CORS,
      });
    }
    if (path === "rpc/get_wholesale_products_availability") {
      return route.fulfill({
        json: [
          {
            product_id: PRODUCT.id,
            daily_global_limit: 100,
            global_paid_qty: 0,
            global_remaining: 100,
            daily_customer_limit: null,
            customer_paid_qty: 0,
            customer_remaining: null,
            effective_remaining: 100,
          },
        ],
        headers: CORS,
      });
    }
    const headers = { ...request.headers() };
    if (headers.authorization === `Bearer ${accessToken}`) delete headers.authorization;
    return route.continue({ headers });
  });
}

test("a wholesale card payment reports begin_checkout and one purchase", async ({ page }) => {
  const sessionId = "cs_test_e2e_wholesale_events";
  const calls = await recordTagCalls(page);
  await signInAsWholesaleMember(page);
  const sent = await payWithoutStripe(
    page,
    `/wholesale/orders?checkout=success&sessionId=${sessionId}`,
  );

  // The shop asks for today's stock once the member is known.
  const stock = page.waitForRequest(/\/rest\/v1\/rpc\/get_wholesale_products_availability/);
  await page.goto("/wholesale/shop");
  await stock;
  await page.getByRole("button", { name: /^Cart/ }).first().click();
  await page.getByRole("button", { name: "Review order" }).click();

  await expect.poll(() => gaEvents(calls, "begin_checkout").length).toBe(1);
  expect(gaEvents(calls, "begin_checkout")[0]).toMatchObject({
    value: PRODUCT.unitPrice * PRODUCT.qty,
    currency: "AUD",
    items: [
      expect.objectContaining({
        item_id: String(PRODUCT.id),
        item_list_name: "wholesale",
        price: PRODUCT.unitPrice,
        quantity: PRODUCT.qty,
      }),
    ],
  });
  expect(metaEvents(calls, "InitiateCheckout")[0]?.[0]).toMatchObject({
    content_ids: [String(PRODUCT.id)],
    num_items: PRODUCT.qty,
  });

  await page
    .locator("label")
    .filter({ hasText: "Pickup store (required)" })
    .getByRole("button")
    .first()
    .click();
  const payButton = page.getByRole("button", { name: /^Pay \$/ });
  await expect(payButton).toBeEnabled();
  await payButton.click();

  await expect.poll(() => gaEvents(calls, "purchase").length, { timeout: 60_000 }).toBe(1);
  await expect(page).toHaveURL(/\/wholesale\/orders/);
  const total = grandTotalSent(sent[0]);
  expect(gaEvents(calls, "purchase")[0]).toMatchObject({
    transaction_id: sessionId,
    value: total,
    currency: "AUD",
    items: [expect.objectContaining({ item_id: String(PRODUCT.id), item_list_name: "wholesale" })],
  });
  const [metaPurchase] = metaEvents(calls, "Purchase");
  expect(metaPurchase[0]).toMatchObject({ value: total, currency: "AUD", num_items: PRODUCT.qty });
  expect(metaPurchase[1]).toEqual({ eventID: `purchase-${sessionId}` });
});
