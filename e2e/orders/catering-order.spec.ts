/**
 * A guest orders catering on the real website, clicking through it the way a
 * customer does, against the deployed Edge Functions.
 *
 * - Paid items (fixed price) go all the way to the Stripe test checkout page.
 *   The draft order that the checkout function saves (is_testing) is deleted
 *   afterwards. No email is sent.
 * - Quote items (no fixed price, such as the platters with sizes) go to the
 *   catering-order function. A real quote request emails staff
 *   (order_notify_email), so by default the test answers in the function's
 *   place and checks the website only. With CATERING_E2E_QUOTE=1 the request
 *   is sent and the test order is cancelled afterwards.
 *
 * Runs only against a local dev server in Stripe test mode, and refuses any
 * order request that is not in test mode. Needs .env.local, including
 * SUPABASE_SERVICE_ROLE_KEY for the clean-up. See tests/README.md.
 */
import { loadEnvConfig } from "@next/env";
import { expect, test, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

loadEnvConfig(process.cwd(), true);

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY ?? "";
const placeQuoteOrders = process.env.CATERING_E2E_QUOTE === "1";

const CUSTOMER = {
  name: "Catering Test",
  email: "catering-test@example.com",
  phone: "0400 000 000",
  street: "1 Test Street",
};

type CateringProduct = {
  id: number;
  name: string;
  unit_price: string | null;
  prices: { size?: string; price?: string }[] | null;
};

type DeliverySuburb = { name: string; postal_code: number; my_distance: number | null };

const created: { drafts: number[]; quotes: { orderId: number; cancelToken: string }[] } = {
  drafts: [],
  quotes: [],
};

type OrderReply = {
  status: number;
  /** True when the test answered instead of the function (quote requests, by default). */
  simulated?: boolean;
  body: {
    url?: string;
    draftOrderId?: number;
    orderId?: number;
    cancelToken?: string;
    error?: string;
  } | null;
};

/** Each page's replies from the order functions, read as they pass through. */
const orderReplies = new WeakMap<Page, OrderReply[]>();

function admin() {
  if (!supabaseUrl || !serviceKey) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be set in .env.local");
  }
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

async function loadMenu() {
  const anon = createClient(supabaseUrl, anonKey, { auth: { persistSession: false } });
  const [products, suburbs] = await Promise.all([
    anon
      .from("products")
      .select("id, name, unit_price, prices")
      .eq("product_type", "catering")
      .eq("is_available", true)
      .eq("is_published", true)
      .order("sort_order")
      .order("id"),
    anon
      .from("delivery_cities")
      .select("name, postal_code, my_distance")
      .not("my_distance", "is", null)
      .order("my_distance"),
  ]);
  if (products.error) throw new Error(products.error.message);
  if (suburbs.error) throw new Error(suburbs.error.message);

  const items = (products.data ?? []) as CateringProduct[];
  const cities = (suburbs.data ?? []) as DeliverySuburb[];
  const hasFixedPrice = (item: CateringProduct) => Boolean(item.unit_price?.trim());

  return {
    // The website takes payment for items with a fixed price…
    paidItem: items.find(hasFixedPrice),
    // …and sends items without one as a quote request.
    quoteItem: items.find((item) => !hasFixedPrice(item) && (item.prices?.length ?? 0) > 0),
    nearestSuburb: cities[0],
    farthestSuburb: cities[cities.length - 1],
  };
}

const menu = loadMenu();

// ---------------------------------------------------------------------------
// Safety: only a local site, only Stripe test mode
// ---------------------------------------------------------------------------

test.beforeEach(async ({ page, baseURL }) => {
  const host = new URL(baseURL ?? "http://localhost").hostname;
  test.skip(
    !["localhost", "127.0.0.1"].includes(host),
    "Places test orders, so it only runs against a local dev server.",
  );

  const replies: OrderReply[] = [];
  orderReplies.set(page, replies);

  await page.route(/\/functions\/v1\/(checkout|catering-order)(\?|$)/, async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await route.continue();
      return;
    }
    const cors = { "Access-Control-Allow-Origin": "*" };
    if (request.postDataJSON()?.mode !== "test") {
      const body = {
        error:
          "Blocked by the test: the site sent a live-mode order. Run the dev server with NEXT_PUBLIC_STRIPE_MODE=test.",
      };
      replies.push({ status: 400, body });
      await route.fulfill({ status: 400, json: body, headers: cors });
      return;
    }

    if (request.url().includes("/catering-order") && !placeQuoteOrders) {
      // A real quote request emails staff, so by default the test answers the
      // way the function does and the request is not sent.
      const body = { orderId: 0, trackingToken: "TEST", cancelToken: "TEST", invoiceNumber: "TEST" };
      replies.push({ status: 200, body, simulated: true });
      await route.fulfill({ status: 200, json: body, headers: cors });
      return;
    }

    // Read the reply here: on success the page leaves for Stripe at once.
    const response = await route.fetch();
    const body = (await response.json().catch(() => null)) as OrderReply["body"];
    if (body?.draftOrderId) created.drafts.push(body.draftOrderId);
    if (body?.orderId && body.cancelToken) {
      created.quotes.push({ orderId: body.orderId, cancelToken: body.cancelToken });
    }
    replies.push({ status: response.status(), body });
    await route.fulfill({ response });
  });
});

async function nextOrderReply(page: Page): Promise<OrderReply> {
  const replies = orderReplies.get(page) ?? [];
  await expect.poll(() => replies.length, { timeout: 60_000 }).toBeGreaterThan(0);
  return replies.shift()!;
}

test.afterAll(async () => {
  if (created.drafts.length === 0 && created.quotes.length === 0) return;
  const supabase = admin();

  for (const draftId of created.drafts) {
    // Only ever remove a test draft (order lines share the order id).
    const { data } = await supabase
      .from("draft_orders")
      .select("id")
      .eq("id", draftId)
      .eq("is_testing", true)
      .maybeSingle();
    if (!data) continue;
    await supabase.from("order_items").delete().eq("order_id", draftId);
    await supabase.from("draft_orders").delete().eq("id", draftId).eq("is_testing", true);
  }

  for (const quote of created.quotes) {
    // The same cancel the customer's "Cancel order" button makes, without its email.
    const { error } = await supabase.rpc("cancel_catering_order", {
      p_order_id: quote.orderId,
      p_cancel_token: quote.cancelToken,
      p_customer_account: null,
      p_archived_reason: "cancelled_by_guest",
    });
    if (error) console.warn(`Could not cancel test order #${quote.orderId}: ${error.message}`);
  }
});

// ---------------------------------------------------------------------------
// What a customer does
// ---------------------------------------------------------------------------

async function openItem(page: Page, itemId: number) {
  await page.goto(`/catering/${itemId}`);
  await page.getByRole("button", { name: "Essential only" }).click();
}

/** Picks a size when the item has sizes, and an option that costs extra when there is one. */
async function chooseAndAdd(page: Page, item: CateringProduct, size?: string) {
  if (size) {
    await page.locator(`#catering-tier-detail-${item.id}`).click();
    await page.getByRole("option", { name: new RegExp(`^${size}`) }).click();
  }

  const options = page.locator("#catering-item-customise-fields");
  if ((await options.count()) > 0) {
    const extra = options.getByRole("button").filter({ hasText: "+$" });
    const option = (await extra.count()) > 0 ? extra.first() : options.getByRole("button").first();
    await option.click();
  }

  await page.getByRole("button", { name: /Add to order/ }).click();
  await page.getByRole("button", { name: "Review order" }).click();
}

function fieldIn(page: Page, label: string) {
  return page.locator("label").filter({ hasText: label });
}

async function fillContactAndDate(page: Page) {
  await page.getByLabel("Your name").fill(CUSTOMER.name);
  await page.getByLabel("Email").fill(CUSTOMER.email);
  await page.getByLabel("Phone").fill(CUSTOMER.phone);

  // The 15th of next month: always at least a day ahead.
  const now = new Date();
  const eventDay = new Date(now.getFullYear(), now.getMonth() + 1, 15);
  const iso = [
    eventDay.getFullYear(),
    String(eventDay.getMonth() + 1).padStart(2, "0"),
    String(eventDay.getDate()).padStart(2, "0"),
  ].join("-");
  await fieldIn(page, "Event date").getByRole("button").click();
  await page.getByRole("button", { name: /Go to the Next Month/ }).click();
  await page.locator(`td[data-day="${iso}"]:not([data-outside]) button`).click();
}

async function chooseDelivery(page: Page, suburb: DeliverySuburb) {
  await page.getByLabel("Street address").fill(CUSTOMER.street);
  await fieldIn(page, "City / postal code").getByRole("combobox").click();
  await page.getByPlaceholder("Type city or postcode…").fill(suburb.name);
  const postcode = String(suburb.postal_code).padStart(4, "0");
  await page.getByRole("option", { name: `${suburb.name} (${postcode})` }).click();

  const sameAsDelivery = page.getByRole("checkbox", { name: "Same as delivery address" });
  if (!(await sameAsDelivery.isChecked())) await sameAsDelivery.check();
}

async function choosePickup(page: Page) {
  await fieldIn(page, "How do you want to receive your order?").getByRole("combobox").click();
  await page.getByRole("option", { name: "Pick up at a store" }).click();
  await fieldIn(page, "Pickup store").getByRole("button").first().click();

  // Billing is asked for separately when picking up.
  await page.getByLabel("Legal name").fill(CUSTOMER.name);
  await page.getByLabel("Street address").fill(CUSTOMER.street);
  await page.getByLabel("City").fill("Hobart");
  await page.getByLabel("Postal code").fill("7000");
}

/** "Proceed to Checkout · Pay $X": the website sends the order and moves on to Stripe. */
async function payOnStripe(page: Page, productName: string) {
  const payButton = page.getByRole("button", { name: /Proceed to Checkout/ });
  await expect(payButton).toBeEnabled();
  const total = /\$([\d,]+\.\d{2})/.exec((await payButton.textContent()) ?? "")?.[1];
  expect(total, "the pay button shows the order total").toBeTruthy();

  await payButton.click();
  const reply = await nextOrderReply(page);
  expect(reply.status, `checkout function said: ${reply.body?.error}`).toBe(200);
  expect(reply.body?.url).toContain("checkout.stripe.com");

  // The order the server saved carries the total the customer was shown. (Stripe's
  // page may show it converted to the visitor's currency, so it is checked here.)
  const { data: draft, error } = await admin()
    .from("draft_orders")
    .select("grand_total, is_testing")
    .eq("id", reply.body?.draftOrderId ?? 0)
    .single();
  expect(error?.message).toBeUndefined();
  expect(draft?.is_testing).toBe(true);
  expect(Number(draft?.grand_total)).toBeCloseTo(Number(total!.replace(/,/g, "")), 2);

  await page.waitForURL(/checkout\.stripe\.com/, { timeout: 60_000 });
  await expect(page.getByText(productName).first()).toBeVisible({ timeout: 30_000 });
}

/** "Place order ($X est.)": the website sends a quote request; no payment yet. */
async function placeQuote(page: Page) {
  const placeButton = page.getByRole("button", { name: /Place order/ });
  await expect(placeButton).toBeEnabled();

  await placeButton.click();
  const reply = await nextOrderReply(page);
  expect(reply.status, `catering-order function said: ${reply.body?.error}`).toBe(200);
  if (reply.simulated) {
    test.info().annotations.push({
      type: "note",
      description: "Website only: the quote request was not sent (set CATERING_E2E_QUOTE=1 to send it).",
    });
  } else {
    expect(reply.body?.orderId).toBeGreaterThan(0);
  }
  await expect(page.getByText("Order placed!")).toBeVisible();
}

// ---------------------------------------------------------------------------
// Orders
// ---------------------------------------------------------------------------

const quoteSuffix = placeQuoteOrders ? "" : " (website only)";

test.describe("guest catering orders", () => {
  test.describe.configure({ timeout: 180_000 });

  test("paid item with an option, delivered to the nearest suburb", async ({ page }) => {
    const { paidItem, nearestSuburb } = await menu;
    test.skip(!paidItem || !nearestSuburb, "No paid catering item or delivery suburb on the menu.");

    await openItem(page, paidItem!.id);
    await chooseAndAdd(page, paidItem!);
    await fillContactAndDate(page);
    await chooseDelivery(page, nearestSuburb!);
    await payOnStripe(page, paidItem!.name);
  });

  test("paid item, delivered to the farthest suburb", async ({ page }) => {
    const { paidItem, farthestSuburb } = await menu;
    test.skip(!paidItem || !farthestSuburb, "No paid catering item or delivery suburb on the menu.");

    await openItem(page, paidItem!.id);
    await chooseAndAdd(page, paidItem!);
    await fillContactAndDate(page);
    await chooseDelivery(page, farthestSuburb!);
    await payOnStripe(page, paidItem!.name);
  });

  test("paid item, picked up from a store", async ({ page }) => {
    const { paidItem } = await menu;
    test.skip(!paidItem, "No paid catering item on the menu.");

    await openItem(page, paidItem!.id);
    await chooseAndAdd(page, paidItem!);
    await fillContactAndDate(page);
    await choosePickup(page);
    await payOnStripe(page, paidItem!.name);
  });

  test(`quote item with a size, delivered${quoteSuffix}`, async ({ page }) => {
    const { quoteItem, nearestSuburb } = await menu;
    test.skip(!quoteItem || !nearestSuburb, "No quote catering item or delivery suburb on the menu.");

    await openItem(page, quoteItem!.id);
    await chooseAndAdd(page, quoteItem!, quoteItem!.prices?.[1]?.size ?? quoteItem!.prices?.[0]?.size);
    await fillContactAndDate(page);
    await chooseDelivery(page, nearestSuburb!);
    await placeQuote(page);
  });

  test(`quote item, picked up from a store${quoteSuffix}`, async ({ page }) => {
    const { quoteItem } = await menu;
    test.skip(!quoteItem, "No quote catering item on the menu.");

    await openItem(page, quoteItem!.id);
    await chooseAndAdd(page, quoteItem!, quoteItem!.prices?.[0]?.size);
    await fillContactAndDate(page);
    await choosePickup(page);
    await placeQuote(page);
  });
});
