import type { APIRequestContext, Page } from "@playwright/test";

const CRAWL_SEEDS = ["/", "/vi"] as const;
const MAX_PAGES_TO_CRAWL = 200;
const PAGE_NAVIGATION_TIMEOUT_MS = 45_000;
const LINK_CHECK_CONCURRENCY = 2;

const SERVER_ERROR_RETRY_DELAY_MS = 1_000;

function isBrokenStatus(status: number): boolean {
  return status === 404 || status >= 500;
}

/**
 * `next dev` can answer a 500 that is not the page's fault: when two requests
 * reach a route with `generateStaticParams` before its result is cached, each
 * rewrites `.next/dev/prerender-manifest.json` and one can read it half-written
 * ("Unexpected end of JSON input"). A real server error fails again on retry.
 */
async function getStatusWithRetry(
  request: APIRequestContext,
  url: string,
): Promise<number> {
  const status = (await request.get(url, { maxRedirects: 5 })).status();
  if (status < 500) {
    return status;
  }

  await new Promise((resolve) => setTimeout(resolve, SERVER_ERROR_RETRY_DELAY_MS));
  return (await request.get(url, { maxRedirects: 5 })).status();
}

const SKIP_PATH_PREFIXES = ["/api", "/admin", "/_next"] as const;

export type BrokenLink = {
  url: string;
  status: number;
  foundOn: string;
};

function normalizePathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) {
    return pathname.slice(0, -1);
  }

  return pathname || "/";
}

export function isMemberProtectedPath(pathname: string): boolean {
  return /\/member\/.+/.test(normalizePathname(pathname));
}

function pageKey(url: URL): string {
  return `${normalizePathname(url.pathname)}${url.search}`;
}

function shouldSkipPath(pathname: string): boolean {
  const path = normalizePathname(pathname);

  if (isMemberProtectedPath(path)) {
    return true;
  }

  return SKIP_PATH_PREFIXES.some(
    (prefix) => path === prefix || path.startsWith(`${prefix}/`),
  );
}

function shouldCrawlPath(pathname: string): boolean {
  if (shouldSkipPath(pathname)) {
    return false;
  }

  const extension = pathname.split("/").pop()?.split(".").at(1);
  return !extension;
}

function resolveInternalUrl(href: string, base: URL, origin: string): URL | null {
  if (
    href.startsWith("#") ||
    href.startsWith("mailto:") ||
    href.startsWith("tel:") ||
    href.startsWith("javascript:")
  ) {
    return null;
  }

  try {
    const url = new URL(href, base);
    return url.origin === origin ? url : null;
  } catch {
    return null;
  }
}

function formatBrokenLinks(brokenLinks: BrokenLink[]): string {
  if (brokenLinks.length === 0) {
    return "";
  }

  return brokenLinks
    .map(
      (link) =>
        `${link.url} returned ${link.status} (found on ${link.foundOn})`,
    )
    .join("\n");
}

async function checkLinksForErrors(
  request: APIRequestContext,
  links: Array<{ url: URL; foundOn: string }>,
  checkedLinks: Set<string>,
  brokenLinks: BrokenLink[],
): Promise<void> {
  const pending: Array<{ url: URL; foundOn: string }> = [];

  for (const link of links) {
    const linkKey = pageKey(link.url);
    if (checkedLinks.has(linkKey)) {
      continue;
    }

    checkedLinks.add(linkKey);
    pending.push(link);
  }

  for (let index = 0; index < pending.length; index += LINK_CHECK_CONCURRENCY) {
    const batch = pending.slice(index, index + LINK_CHECK_CONCURRENCY);

    await Promise.all(
      batch.map(async ({ url, foundOn }) => {
        const status = await getStatusWithRetry(request, url.href);

        if (isBrokenStatus(status)) {
          brokenLinks.push({ url: url.href, status, foundOn });
        }
      }),
    );
  }
}

export async function findBrokenInternalLinks(
  page: Page,
  request: APIRequestContext,
  baseURL: string,
): Promise<BrokenLink[]> {
  const origin = new URL(baseURL).origin;
  const toVisit = [...CRAWL_SEEDS];
  const visitedPages = new Set<string>();
  const checkedLinks = new Set<string>();
  const brokenLinks: BrokenLink[] = [];

  while (toVisit.length > 0 && visitedPages.size < MAX_PAGES_TO_CRAWL) {
    const nextPath = toVisit.shift();
    if (!nextPath) {
      break;
    }

    const currentUrl = new URL(nextPath, origin);
    const currentKey = pageKey(currentUrl);

    if (visitedPages.has(currentKey) || shouldSkipPath(currentUrl.pathname)) {
      continue;
    }

    visitedPages.add(currentKey);

    let pageStatus = 0;
    let hrefs: string[] = [];

    try {
      const navigate = () =>
        page.goto(currentUrl.href, {
          waitUntil: "domcontentloaded",
          timeout: PAGE_NAVIGATION_TIMEOUT_MS,
        });
      let response = await navigate();
      if ((response?.status() ?? 0) >= 500) {
        // Same transient `next dev` race as in getStatusWithRetry.
        await page.waitForTimeout(SERVER_ERROR_RETRY_DELAY_MS);
        response = await navigate();
      }
      pageStatus = response?.status() ?? 0;

      if (isBrokenStatus(pageStatus)) {
        brokenLinks.push({
          url: currentUrl.href,
          status: pageStatus,
          foundOn: "crawl seed",
        });
        continue;
      }

      hrefs = await page.locator("a[href]").evaluateAll((anchors) =>
        anchors
          .map((anchor) => anchor.getAttribute("href"))
          .filter((href): href is string => Boolean(href)),
      );
    } catch {
      continue;
    }

    const linksToCheck: Array<{ url: URL; foundOn: string }> = [];

    for (const href of hrefs) {
      const linkUrl = resolveInternalUrl(href, currentUrl, origin);
      if (!linkUrl || shouldSkipPath(linkUrl.pathname)) {
        continue;
      }

      linksToCheck.push({ url: linkUrl, foundOn: currentUrl.href });

      const linkKey = pageKey(linkUrl);

      if (
        shouldCrawlPath(linkUrl.pathname) &&
        !visitedPages.has(linkKey) &&
        !toVisit.includes(`${linkUrl.pathname}${linkUrl.search}`)
      ) {
        toVisit.push(`${linkUrl.pathname}${linkUrl.search}`);
      }
    }

    await checkLinksForErrors(request, linksToCheck, checkedLinks, brokenLinks);
  }

  return brokenLinks;
}

export { formatBrokenLinks };
