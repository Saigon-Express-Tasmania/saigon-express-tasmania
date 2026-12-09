/**
 * The cookie banner's buttons are never covered by the floating message
 * buttons (FloatingWidgets): while the banner is open they sit above it
 * (CookieConsent publishes its height as `--cookie-banner-height`), and they
 * go back to the corner once a choice is made.
 *
 * Order attribution depends on "Accept all" (src/lib/order-attribution.ts),
 * so a covered button means fewer orders we can trace back to a post.
 */
import { expect, test, type Locator, type Page } from "@playwright/test";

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
      if (hit && target.contains(hit)) return "itself";
      return hit?.getAttribute("aria-label") ?? hit?.tagName ?? "nothing";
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
