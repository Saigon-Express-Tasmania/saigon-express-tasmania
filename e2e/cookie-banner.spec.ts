/**
 * The cookie banner's buttons are never covered by what is fixed to the
 * bottom of the screen: the floating message buttons (FloatingWidgets) and
 * the cart bars of the menu and catering pages. While the banner is open they
 * sit above it (CookieConsent publishes its height as
 * `--cookie-banner-height`), and they go back down once a choice is made.
 *
 * Order attribution depends on "Accept all" (src/lib/order-attribution.ts),
 * so a covered button means fewer orders we can trace back to a post.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";
import { paidCateringItem } from "./helpers/catering";

const VIEWPORTS = [
  { width: 375, height: 812 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
];

/** What a click at the left, centre and right of the element lands on. */
async function hitsAcross(element: Locator): Promise<string[]> {
  return element.evaluate((target) => {
    const box = target.getBoundingClientRect();
    const y = box.top + box.height / 2;
    return [box.left + 2, box.left + box.width / 2, box.right - 2].map((x) => {
      const hit = document.elementFromPoint(x, y);
      if (!hit) return "nothing";
      if (target.contains(hit)) return "itself";
      const control = hit.closest("a, button") ?? hit;
      const name = control.getAttribute("aria-label") ?? control.textContent?.trim().slice(0, 40);
      return `${control.tagName} ${name ?? ""}`.trim();
    });
  });
}

function bannerButtons(page: Page) {
  return {
    banner: page.getByRole("dialog", { name: "Cookie consent" }),
    accept: page.getByRole("button", { name: "Accept all" }),
    essential: page.getByRole("button", { name: "Essential only" }),
    messenger: page.getByRole("link", { name: "Message Saigon Express on Facebook" }),
  };
}

for (const viewport of VIEWPORTS) {
  test(`cookie banner buttons are not covered at ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto("/");
    const { banner, accept, essential, messenger } = bannerButtons(page);
    await expect(accept).toBeVisible();
    await expect(messenger).toBeVisible();

    expect(await hitsAcross(accept), "Accept all").toEqual(["itself", "itself", "itself"]);
    expect(await hitsAcross(essential), "Essential only").toEqual(["itself", "itself", "itself"]);

    // The message buttons stay usable, above the banner.
    const bannerTop = (await banner.boundingBox())!.y;
    const messengerBox = (await messenger.boundingBox())!;
    expect(messengerBox.y + messengerBox.height).toBeLessThanOrEqual(bannerTop);
    expect(await hitsAcross(messenger), "Messenger").toEqual(["itself", "itself", "itself"]);
  });
}

test("the message buttons go back to the corner after a choice, and up again when the banner reopens", async ({ page }) => {
  const viewport = { width: 1024, height: 768 };
  await page.setViewportSize(viewport);
  await page.goto("/");
  const { banner, accept, messenger } = bannerButtons(page);
  // Its `bottom`, not its box: the pointer left on "Accept all" can end up
  // over the button as it slides down, and hover scales it.
  const messengerBottom = () =>
    messenger.evaluate((link) => Math.round(parseFloat(getComputedStyle(link).bottom)));

  await accept.click();
  await expect(banner).toBeHidden();
  // 20px from the bottom (FloatingWidgets' BASE_BOTTOM_PX), once it has slid down.
  await expect.poll(messengerBottom).toBe(20);
  expect(await hitsAcross(messenger), "Messenger").toEqual(["itself", "itself", "itself"]);

  await page.getByRole("button", { name: "Cookie settings" }).click();
  await expect(banner).toBeVisible();
  const bannerHeight = Math.ceil((await banner.boundingBox())!.height);
  await expect.poll(messengerBottom).toBe(20 + bannerHeight);
  expect(await hitsAcross(accept), "Accept all").toEqual(["itself", "itself", "itself"]);
});

test("the catering cart bar sits above the banner on a phone", async ({ page }) => {
  const item = await paidCateringItem();
  test.skip(!item, "No paid catering item on the menu.");
  await page.setViewportSize({ width: 375, height: 812 });
  await page.goto(`/catering/${item!.id}`);
  const { banner, accept, essential } = bannerButtons(page);
  await expect(accept).toBeVisible();

  // Add it without choosing on the banner first, then close the cart.
  const options = page.locator("#catering-item-customise-fields");
  if ((await options.count()) > 0) {
    await options.getByRole("button").first().click();
  }
  await page.getByRole("button", { name: /Add to order/ }).click();
  const closeCart = page.getByRole("button", { name: "×", exact: true });
  await closeCart.click();
  await expect(closeCart).toBeHidden(); // it slides away
  const cartBar = page.getByRole("button", { name: /View catering cart/ });
  await expect(cartBar).toBeVisible();

  expect(await hitsAcross(accept), "Accept all").toEqual(["itself", "itself", "itself"]);
  expect(await hitsAcross(essential), "Essential only").toEqual(["itself", "itself", "itself"]);
  const bannerTop = (await banner.boundingBox())!.y;
  const barBox = (await cartBar.boundingBox())!;
  expect(barBox.y + barBox.height).toBeLessThanOrEqual(bannerTop);

  // Back down to the bottom once the visitor has chosen.
  await accept.click();
  await expect(banner).toBeHidden();
  await expect
    .poll(async () => {
      const box = (await cartBar.boundingBox())!;
      return Math.round(812 - (box.y + box.height));
    })
    .toBe(20);
});

test("the menu checkout bar sits above the banner on a phone", async ({ page, request }) => {
  const xml = await (await request.get("/sitemap.xml")).text();
  const menuItem = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)]
    .map(([, loc]) => new URL(loc).pathname)
    .find((path) => /^\/menu\/[^/]+$/.test(path));
  expect(menuItem, "a menu item in the sitemap").toBeTruthy();

  // A cart kept from an earlier visit (CartContext, "saigon-cart-v2").
  await page.addInitScript(() => {
    const line = {
      cartLineId: "e2e-banner",
      item: { id: 1, name: "Test roll", category: "Rolls", price: "12.50", isAvailable: true, energy: 0 },
      qty: 1,
    };
    window.localStorage.setItem(
      "saigon-cart-v2",
      JSON.stringify({ state: { cart: [line] }, version: 0 }),
    );
  });
  await page.setViewportSize({ width: 375, height: 812 });

  for (const path of ["/menu", menuItem!]) {
    await page.goto(path);
    const { banner, accept, essential } = bannerButtons(page);
    const checkoutBar = page.getByRole("button", { name: /Choose Your Store & Checkout/ });
    await expect(accept, path).toBeVisible();
    await expect(checkoutBar, path).toBeVisible();

    expect(await hitsAcross(accept), `Accept all on ${path}`).toEqual(["itself", "itself", "itself"]);
    expect(await hitsAcross(essential), `Essential only on ${path}`).toEqual(["itself", "itself", "itself"]);
    const bannerTop = (await banner.boundingBox())!.y;
    const barBox = (await checkoutBar.boundingBox())!;
    expect(barBox.y + barBox.height, path).toBeLessThanOrEqual(bannerTop);
  }
});
