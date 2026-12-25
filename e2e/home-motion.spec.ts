import { expect, test, type Page } from "@playwright/test";

/**
 * The home page's animations: the Pause/Play button, that nothing on the page
 * depends on them, and the parts visitors scroll or swipe themselves.
 */

const PHONE = { width: 390, height: 844 };
const PLAY = /play animations/i;
const PAUSE = /pause animations/i;

async function openHome(page: Page, path = "/") {
  await page.addInitScript(() =>
    window.localStorage.setItem("saigon-cookie-consent", "rejected"),
  );
  await page.goto(path);
  await expect(page.locator("[data-home-motion]")).toHaveAttribute(
    "data-motion",
    /on|off/,
  );
}

/** Scrolls to the bottom in half screens, the way a visitor would pass by. */
async function scrollThrough(page: Page) {
  await page.evaluate(async () => {
    const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
    for (let y = 0; y < document.documentElement.scrollHeight; y += window.innerHeight / 2) {
      window.scrollTo({ top: y, behavior: "instant" });
      await pause(90);
    }
  });
}

/** Text of every animated block that can't be seen, wherever it is on the page. */
function hiddenBlocks(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll(
        "[data-anim], .hm-word > span, .hm-dish-text, .hm-bm-label, .hm-hero-fade",
      ),
    ]
      .filter((el) => {
        const { opacity, transform } = getComputedStyle(el);
        return (
          Number(opacity) < 0.99 ||
          !["none", "matrix(1, 0, 0, 1, 0, 0)"].includes(transform)
        );
      })
      .map((el) => el.textContent?.trim().slice(0, 40)),
  );
}

/** CSS animations of the page (not of the header or footer) that are moving. */
function runningAnimations(page: Page) {
  return page.evaluate(() => {
    const root = document.querySelector("[data-home-motion]");
    return document
      .getAnimations()
      .filter((animation) => {
        const target = (animation.effect as KeyframeEffect | null)?.target;
        return animation.playState === "running" && target && root?.contains(target);
      })
      .map((animation) => (animation as CSSAnimation).animationName);
  });
}

test.describe("home page motion", () => {
  test("stays still on a device that asks for less motion, until Play", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openHome(page);

    const root = page.locator("[data-home-motion]");
    await expect(root).toHaveAttribute("data-motion", "off");
    // Longer than the hero waits before it loads its video.
    await page.waitForTimeout(4500);
    await expect(page.locator("[data-hero] video source")).toHaveCount(0);
    expect(await hiddenBlocks(page)).toEqual([]);
    expect(await runningAnimations(page)).toEqual([]);

    await page.getByRole("button", { name: PLAY }).click();
    await expect(root).toHaveAttribute("data-motion", "on");
    await expect(page.locator("[data-hero] video source")).toHaveCount(1);
    expect(await runningAnimations(page)).toContain("hm-sway");

    // The choice outlives the visit.
    await page.reload();
    await expect(root).toHaveAttribute("data-motion", "on");
  });

  test("Pause stops everything and is remembered", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openHome(page);

    const root = page.locator("[data-home-motion]");
    await expect(root).toHaveAttribute("data-motion", "on");
    await page.getByRole("button", { name: PAUSE }).click();
    await expect(root).toHaveAttribute("data-motion", "off");
    await expect(page.getByRole("button", { name: PLAY })).toBeVisible();
    expect(await hiddenBlocks(page)).toEqual([]);
    expect(await runningAnimations(page)).toEqual([]);

    await page.reload();
    await expect(root).toHaveAttribute("data-motion", "off");
  });

  for (const { name, path, viewport } of [
    { name: "English on a desktop", path: "/", viewport: { width: 1440, height: 900 } },
    { name: "Vietnamese on a phone", path: "/vi", viewport: PHONE },
  ]) {
    test(`shows everything once scrolled past: ${name}`, async ({ page }) => {
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(String(error)));
      page.on("console", (message) => {
        if (message.type() === "error") errors.push(message.text());
      });
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await openHome(page, path);
      await expect(page.locator("[data-home-motion]")).toHaveClass(/hm-ready/);

      await scrollThrough(page);
      await expect
        .poll(
          () =>
            page.evaluate(() =>
              [...document.querySelectorAll("[data-anim]")]
                .filter(
                  (el) =>
                    !el.hasAttribute("data-inview") ||
                    Number(getComputedStyle(el).opacity) < 0.99,
                )
                .map((el) => el.textContent?.trim().slice(0, 40)),
            ),
          { timeout: 8000 },
        )
        .toEqual([]);

      const sideways = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(sideways).toBeLessThanOrEqual(0);
      expect(errors).toEqual([]);
    });
  }

  // The texts can be edited in the admin, and Vietnamese ones are often longer.
  for (const { path, viewport } of [
    { path: "/", viewport: { width: 360, height: 640 } },
    { path: "/vi", viewport: { width: 390, height: 664 } },
    { path: "/vi", viewport: { width: 1366, height: 650 } },
    { path: "/vi", viewport: { width: 2560, height: 1300 } },
  ]) {
    test(`hero text and ribbons fit ${path} at ${viewport.width}×${viewport.height}`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openHome(page, path);

      const { headerGap, ribbonGap, uncovered } = await page.evaluate(() => {
        const box = (el: Element) => el.getBoundingClientRect();
        const hero = document.querySelector("[data-hero]")!;
        const ribbons = [...document.querySelectorAll<HTMLElement>(".hm-ticker-ribbon")];
        const buttons = [...hero.querySelectorAll("a, button")].map((el) => box(el).bottom);
        return {
          headerGap: box(hero.querySelector(".hm-hero-badge")!).top - box(hero).top,
          ribbonGap: Math.min(...ribbons.map((el) => box(el).top)) - Math.max(...buttons),
          // One set of words is always on its way out: the rest must be enough.
          uncovered: ribbons.map((ribbon) => {
            const sets = [...ribbon.querySelectorAll<HTMLElement>(".hm-ticker-set")];
            const words = sets.reduce((sum, set) => sum + set.offsetWidth, 0);
            return Math.max(0, ribbon.offsetWidth - (words - sets[0].offsetWidth));
          }),
        };
      });
      expect(headerGap).toBeGreaterThan(20);
      expect(ribbonGap).toBeGreaterThan(5);
      expect(uncovered).toEqual([0, 0]);
    });
  }

  test("names the bánh mì's ingredients while the section is held", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await openHome(page);
    await expect(page.locator("[data-home-motion]")).toHaveClass(/hm-ready/);

    const scrollTo = (progress: number) =>
      page.evaluate((progress) => {
        const section = document.querySelector<HTMLElement>("[data-banh-mi]")!;
        const stage = section.querySelector<HTMLElement>("[data-bm-stage]")!;
        const start = window.scrollY + section.getBoundingClientRect().top - 64;
        const room = section.offsetHeight - stage.offsetHeight;
        window.scrollTo({ top: start + progress * room, behavior: "instant" });
      }, progress);
    const named = page.locator(".hm-bm-callouts li[data-on]");

    await scrollTo(0.1);
    await expect(named).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "The Original. The Iconic." })).toBeVisible();
    await scrollTo(0.95);
    await expect(named).toHaveText([
      "Crispy roast pork",
      "Pickled carrot",
      "Fresh coriander",
      "Fresh chilli",
      "Cucumber",
    ]);
    // Held: the photo fills the window under the header.
    const top = await page
      .locator("[data-bm-stage]")
      .evaluate((stage) => Math.round(stage.getBoundingClientRect().top));
    expect(top).toBe(64);
  });

  test("phones swipe the best sellers and the reviews, never the page", async ({
    browser,
    baseURL,
  }) => {
    const context = await browser.newContext({
      baseURL,
      viewport: PHONE,
      isMobile: true,
      hasTouch: true,
      reducedMotion: "no-preference",
    });
    const page = await context.newPage();
    await openHome(page);
    await expect(page.locator("[data-home-motion]")).toHaveClass(/hm-ready/);

    const dishes = page.locator(".hm-susan-dishes a");
    await expect(dishes).toHaveCount(4);
    for (const dish of await dishes.all()) {
      expect(await dish.getAttribute("href")).toMatch(/^\/menu\/.+/);
    }
    const row = page.locator(".hm-susan-dishes");
    expect(
      await row.evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeGreaterThan(PHONE.width);

    // A finger drags the reviews to the left.
    const strip = page.locator(".hm-reviews");
    await strip.evaluate((el) => {
      const { top, height } = el.getBoundingClientRect();
      window.scrollTo({
        top: window.scrollY + top + height / 2 - window.innerHeight / 2,
        behavior: "instant",
      });
    });
    await expect(strip).toHaveAttribute("data-looping", "true");
    const offset = () =>
      strip.evaluate((el) =>
        Math.round(-new DOMMatrix(getComputedStyle(el.firstElementChild!).transform).e),
      );
    const before = await offset();
    const box = (await strip.boundingBox())!;
    const y = box.y + box.height / 2;
    const touch = await context.newCDPSession(page);
    const send = (type: string, x?: number) =>
      touch.send("Input.dispatchTouchEvent", {
        type: type as "touchStart",
        touchPoints: x === undefined ? [] : [{ x, y }],
      });
    await send("touchStart", 330);
    for (let x = 310; x >= 90; x -= 20) await send("touchMove", x);
    await send("touchEnd");
    expect((await offset()) - before).toBeGreaterThan(150);

    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await context.close();
  });
});
