/**
 * A guest's catering order on the website, up to the moment it is sent, for
 * tests that answer the order functions themselves (no order is placed).
 */
import { expect, type Page } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";

export type CateringProduct = {
  id: number;
  name: string;
  unit_price: string | null;
  prices: Array<{ size?: string | null }> | null;
};

/**
 * Published catering items, as e2e/orders/catering-order.spec.ts picks them:
 * one with a fixed price (paid by card) and one without (a quote request).
 * Needs `loadEnvConfig` to have run.
 */
export async function cateringMenu(): Promise<{
  paidItem: CateringProduct | undefined;
  quoteItem: CateringProduct | undefined;
}> {
  const supabase = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? "",
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "",
    { auth: { persistSession: false } },
  );
  const { data, error } = await supabase
    .from("products")
    .select("id, name, unit_price, prices")
    .eq("product_type", "catering")
    .eq("is_available", true)
    .eq("is_published", true)
    .order("sort_order")
    .order("id");
  if (error) throw new Error(error.message);
  const items = (data ?? []) as CateringProduct[];
  const hasFixedPrice = (item: CateringProduct) => Boolean(item.unit_price?.trim());
  return {
    paidItem: items.find(hasFixedPrice),
    quoteItem: items.find((item) => !hasFixedPrice(item) && (item.prices?.length ?? 0) > 0),
  };
}

/** A catering item with a fixed price. */
export async function paidCateringItem(): Promise<CateringProduct | undefined> {
  return (await cateringMenu()).paidItem;
}

/**
 * On an item's page: picks the first size (quote items) and option, adds it
 * and opens the order review.
 */
export async function addToCateringOrder(page: Page, item: CateringProduct): Promise<void> {
  const size = item.unit_price?.trim() ? undefined : item.prices?.[0]?.size;
  if (size) {
    await page.locator(`#catering-tier-detail-${item.id}`).click();
    await page.getByRole("option", { name: new RegExp(`^${size}`) }).click();
  }
  const options = page.locator("#catering-item-customise-fields");
  if ((await options.count()) > 0) {
    await options.getByRole("button").first().click();
  }
  await page.getByRole("button", { name: /Add to order/ }).click();
  await page.getByRole("button", { name: "Review order" }).click();
}

/** The orders test's guest, picking up so no suburb is needed. */
export async function fillCateringPickupDetails(page: Page): Promise<void> {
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
}

/** Adds a paid item and sends the order to the `checkout` function. */
export async function sendCateringOrder(page: Page, item: CateringProduct): Promise<void> {
  await addToCateringOrder(page, item);
  await fillCateringPickupDetails(page);
  const payButton = page.getByRole("button", { name: /Proceed to Checkout/ });
  await expect(payButton).toBeEnabled();
  await payButton.click();
}
