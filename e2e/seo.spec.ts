import {
  expect,
  test as base,
  type APIRequestContext,
  type APIResponse,
} from "@playwright/test";

/**
 * SEO checks against the raw server HTML (what a crawler receives before any
 * JavaScript runs). The sitemap is the source of truth for "indexable pages":
 * every URL in it must be self-canonical, have reciprocal hreflang links and
 * carry its own title and description.
 */

const BRAND = "Saigon Express Tasmania";
/** How many menu items / catering items / news posts to check per locale. */
const DYNAMIC_SAMPLE_SIZE = Number(process.env.SEO_DYNAMIC_SAMPLE ?? 4);

type SitemapEntry = {
  /** Pathname + search, e.g. `/vi/menu?category=soup`. */
  path: string;
  alternates: Record<string, string>;
};

function toPath(url: string): string {
  const parsed = new URL(url.replace(/&amp;/g, "&"));
  const pathname =
    parsed.pathname.length > 1 && parsed.pathname.endsWith("/")
      ? parsed.pathname.slice(0, -1)
      : parsed.pathname || "/";
  return `${pathname}${parsed.search}`;
}

function localeOf(path: string): "en" | "vi" {
  return path === "/vi" || path.startsWith("/vi/") || path.startsWith("/vi?")
    ? "vi"
    : "en";
}

function decodeEntities(value: string): string {
  return value
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function firstMatch(html: string, pattern: RegExp): string | null {
  const value = html.match(pattern)?.[1];
  return value === undefined ? null : decodeEntities(value);
}

function hreflangLinks(html: string): Record<string, string> {
  const links: Record<string, string> = {};
  for (const match of html.matchAll(
    /<link rel="alternate" hrefLang="([^"]+)" href="([^"]+)"/gi,
  )) {
    links[match[1]] = toPath(match[2]);
  }
  return links;
}

function jsonLdNodes(html: string): Array<Record<string, unknown>> {
  const nodes: Array<Record<string, unknown>> = [];
  for (const match of html.matchAll(
    /<script type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/g,
  )) {
    // Throws (and fails the test) when a block is not valid JSON.
    const data = JSON.parse(match[1]) as Record<string, unknown>;
    const graph = data["@graph"];
    nodes.push(...(Array.isArray(graph) ? graph : [data]));
  }
  return nodes;
}

function jsonLdTypes(html: string): string[] {
  return jsonLdNodes(html).map((node) => String(node["@type"]));
}

type Fetch = (
  path: string,
  options?: { maxRedirects?: number },
) => Promise<APIResponse>;

/**
 * `fetchPage` requests a path the way a crawler does: no cookies carried over
 * from the other language. (The site no longer stores a language cookie —
 * the locale comes only from the URL path — but separate cookie jars keep each
 * language's requests independent should that ever change.)
 */
const test = base.extend<{ fetchPage: Fetch }>({
  fetchPage: async ({ playwright, baseURL }, provide) => {
    const contexts = new Map<string, APIRequestContext>();
    await provide(async (path, options) => {
      const locale = localeOf(path);
      let context = contexts.get(locale);
      if (!context) {
        context = await playwright.request.newContext({ baseURL });
        contexts.set(locale, context);
      }
      return context.get(path, options);
    });
    await Promise.all(
      [...contexts.values()].map((context) => context.dispose()),
    );
  },
});

async function fetchSitemap(fetchPage: Fetch): Promise<SitemapEntry[]> {
  const response = await fetchPage("/sitemap.xml");
  expect(response.status()).toBe(200);
  const xml = await response.text();

  return [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(([, block]) => {
    const loc = block.match(/<loc>([^<]+)<\/loc>/)?.[1] ?? "";
    const alternates: Record<string, string> = {};
    for (const link of block.matchAll(
      /<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"/g,
    )) {
      alternates[link[1]] = toPath(link[2]);
    }
    return { path: toPath(loc), alternates };
  });
}

const DYNAMIC_PAGE_PATTERN = /^(?:\/vi)?\/(menu|catering|news)\/[^/?]+$/;

/** Blog articles: English only (see `englishOnly` in src/app/sitemap.ts). */
const ARTICLE_PATTERN = /^\/news\/[^/?]+$/;

/** Every static and category URL, plus a sample of each kind of detail page. */
function pagesToCheck(entries: SitemapEntry[]): SitemapEntry[] {
  const sampled = new Map<string, number>();
  return entries.filter((entry) => {
    const kind = entry.path.match(DYNAMIC_PAGE_PATTERN)?.[1];
    if (!kind) return true;
    const key = `${localeOf(entry.path)}:${kind}`;
    const seen = sampled.get(key) ?? 0;
    sampled.set(key, seen + 1);
    return seen < DYNAMIC_SAMPLE_SIZE;
  });
}

test.describe("seo", () => {
  test("sitemap lists every kind of public page in both languages, articles in English", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const paths = new Set(entries.map((entry) => entry.path));

    for (const expected of [
      "/",
      "/vi",
      "/menu",
      "/vi/menu",
      "/catering",
      "/wholesale",
      "/franchise",
      "/news",
      "/nutrition",
      "/stores",
      "/privacy-policy",
      "/terms-of-service",
    ]) {
      expect(paths, `sitemap is missing ${expected}`).toContain(expected);
    }

    for (const kind of ["menu", "catering"]) {
      for (const prefix of ["", "/vi"]) {
        const pattern = new RegExp(`^${prefix}/${kind}/[^/?]+$`);
        expect(
          entries.some((entry) => pattern.test(entry.path)),
          `sitemap has no ${prefix}/${kind}/<item> entries`,
        ).toBe(true);
      }
    }

    // Articles are written in English only: one entry each, no /vi copy.
    expect(
      entries.some((entry) => ARTICLE_PATTERN.test(entry.path)),
      "sitemap has no /news/<item> entries",
    ).toBe(true);
    expect(
      entries.filter((entry) => /^\/vi\/news\/[^/?]+$/.test(entry.path)).map((entry) => entry.path),
      "sitemap lists Vietnamese copies of English-only articles",
    ).toEqual([]);

    expect(
      entries.some((entry) => /^\/menu\?category=/.test(entry.path)),
      "sitemap has no menu category entries",
    ).toBe(true);

    for (const prefix of ["", "/vi"]) {
      const pattern = new RegExp(`^${prefix}/stores/[^/?]+$`);
      expect(
        entries.some((entry) => pattern.test(entry.path)),
        `sitemap has no ${prefix}/stores/<store> entries`,
      ).toBe(true);
    }

    for (const entry of entries) {
      if (ARTICLE_PATTERN.test(entry.path)) {
        expect(entry.alternates, `hreflang alternates for ${entry.path}`).toEqual({});
        continue;
      }
      expect(
        Object.keys(entry.alternates).sort(),
        `hreflang alternates for ${entry.path}`,
      ).toEqual(["en", "vi", "x-default"]);
      expect(entry.alternates["x-default"]).toBe(entry.alternates.en);
      expect(entry.alternates[localeOf(entry.path)]).toBe(entry.path);
    }

    for (const privatePrefix of ["/member", "/checkout", "/order-tracking"]) {
      expect(
        entries.some((entry) =>
          entry.path.replace(/^\/vi/, "").startsWith(privatePrefix),
        ),
        `sitemap must not list ${privatePrefix}`,
      ).toBe(false);
    }
  });

  test("indexable pages have their own title, description, canonical and hreflang", async ({ fetchPage }) => {
    const pages = pagesToCheck(await fetchSitemap(fetchPage));
    const problems: string[] = [];
    const titlesByLocale = new Map<string, Map<string, string>>();

    for (const { path, alternates } of pages) {
      const response = await fetchPage(path, { maxRedirects: 0 });
      const report = (message: string) => problems.push(`${path}: ${message}`);

      if (response.status() !== 200) {
        report(`status ${response.status()}`);
        continue;
      }

      const html = await response.text();
      const locale = localeOf(path);

      const lang = firstMatch(html, /<html[^>]*\slang="([^"]+)"/);
      if (lang !== locale) report(`<html lang="${lang}">, expected ${locale}`);

      const title = firstMatch(html, /<title>([^<]*)<\/title>/)?.trim() ?? "";
      if (!title) {
        report("missing <title>");
      } else {
        if (title.split(BRAND).length - 1 !== 1) {
          report(`brand should appear exactly once in title "${title}"`);
        }
        if (!DYNAMIC_PAGE_PATTERN.test(path)) {
          const titles = titlesByLocale.get(locale) ?? new Map();
          titlesByLocale.set(locale, titles);
          const duplicateOf = titles.get(title);
          if (duplicateOf) report(`same title as ${duplicateOf}: "${title}"`);
          titles.set(title, path);
        }
      }

      const description = firstMatch(
        html,
        /<meta name="description" content="([^"]*)"/,
      );
      if (!description?.trim()) report("missing meta description");

      const robots = firstMatch(html, /<meta name="robots" content="([^"]*)"/);
      if (robots?.includes("noindex")) report(`is noindex (${robots})`);

      const canonical = firstMatch(
        html,
        /<link rel="canonical" href="([^"]+)"/,
      );
      if (!canonical) report("missing canonical");
      else if (toPath(canonical) !== path) {
        report(`canonical points to ${toPath(canonical)}`);
      }

      const ogUrl = firstMatch(html, /<meta property="og:url" content="([^"]+)"/);
      if (!ogUrl) report("missing og:url");
      else if (toPath(ogUrl) !== path) report(`og:url is ${toPath(ogUrl)}`);

      if (!firstMatch(html, /<meta property="og:image" content="([^"]+)"/)) {
        report("missing og:image");
      }

      const links = hreflangLinks(html);
      for (const code of ["en", "vi", "x-default"]) {
        if (links[code] !== alternates[code]) {
          report(
            `hreflang ${code} is ${links[code] ?? "missing"}, sitemap says ${alternates[code]}`,
          );
        }
      }

      const headings = html.match(/<h1[\s>]/g)?.length ?? 0;
      if (headings !== 1) report(`${headings} <h1> elements in server HTML`);

      if (/href="\/vi\/vi(\/|")/.test(html)) {
        report("contains a double-prefixed /vi/vi link");
      }

      try {
        jsonLdNodes(html);
      } catch (error) {
        report(`invalid JSON-LD (${(error as Error).message})`);
      }
    }

    expect(pages.length).toBeGreaterThan(30);
    expect(problems, problems.join("\n")).toEqual([]);
  });

  test("key pages carry structured data", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const firstOf = (pattern: RegExp) =>
      entries.find((entry) => pattern.test(entry.path))?.path;

    // A list of types means "any one of them".
    const expectations: Array<[string | undefined, (string | string[])[]]> = [
      ["/", ["Organization", "WebSite", "Restaurant"]],
      ["/vi", ["Organization", "WebSite", "Restaurant"]],
      ["/menu", ["Menu"]],
      ["/stores", ["Restaurant"]],
      [firstOf(/^\/stores\/[^/?]+$/), ["Restaurant", "BreadcrumbList"]],
      [firstOf(/^\/vi\/stores\/[^/?]+$/), ["Restaurant", "BreadcrumbList"]],
      ["/catering", ["Service"]],
      ["/wholesale", ["Service"]],
      ["/faq", ["FAQPage"]],
      [firstOf(/^\/menu\/[^/?]+$/), ["MenuItem", "BreadcrumbList"]],
      [firstOf(/^\/catering\/[^/?]+$/), ["Product", "BreadcrumbList"]],
      // News is a NewsArticle; guides and recipes are a BlogPosting
      // (buildBlogArticleNode in src/lib/json-ld/article.ts).
      [firstOf(ARTICLE_PATTERN), [["NewsArticle", "BlogPosting"], "BreadcrumbList"]],
      // The article list (src/lib/json-ld/blog.ts): an ItemList inside a CollectionPage.
      ["/news", ["CollectionPage", "BreadcrumbList"]],
      ["/vi/news", ["CollectionPage", "BreadcrumbList"]],
    ];

    for (const [path, expectedTypes] of expectations) {
      expect(path, "sitemap entry for a structured-data page").toBeTruthy();
      const html = await (await fetchPage(path!)).text();
      const types = jsonLdTypes(html);
      for (const type of expectedTypes) {
        if (Array.isArray(type)) {
          expect(
            type.some((candidate) => types.includes(candidate)),
            `${path} JSON-LD types ${JSON.stringify(types)} include one of ${type.join(", ")}`,
          ).toBe(true);
        } else {
          expect(types, `${path} JSON-LD types`).toContain(type);
        }
      }
    }
  });

  test("store pages target their suburb and link to each other", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const storePaths = entries
      .map((entry) => entry.path)
      .filter((path) => /^\/stores\/[^/?]+$/.test(path));
    expect(storePaths.length).toBeGreaterThan(1);

    // The store finder is how crawlers (and people) reach each store page.
    const finderHtml = await (await fetchPage("/stores")).text();
    for (const path of storePaths) {
      expect(finderHtml, `/stores links to ${path}`).toContain(`href="${path}"`);
    }

    for (const path of storePaths) {
      const html = await (await fetchPage(path)).text();

      const restaurant = jsonLdNodes(html).find(
        (node) => node["@type"] === "Restaurant",
      );
      expect(restaurant, `${path} Restaurant JSON-LD`).toBeTruthy();
      expect(toPath(String(restaurant!.url)), `${path} Restaurant url`).toBe(path);
      const address = restaurant!.address as Record<string, unknown> | undefined;
      expect(address?.streetAddress, `${path} street address`).toBeTruthy();
      expect(address?.addressRegion, `${path} region`).toBe("TAS");

      expect(
        firstMatch(html, /<meta name="geo\.region" content="([^"]*)"/),
        `${path} geo.region`,
      ).toBe("AU-TAS");
      expect(
        firstMatch(html, /<meta name="geo\.placename" content="([^"]*)"/),
        `${path} geo.placename`,
      ).toBeTruthy();

      expect(
        storePaths.some(
          (other) => other !== path && html.includes(`href="${other}"`),
        ),
        `${path} links to another store`,
      ).toBe(true);
    }

    for (const path of ["/stores/no-such-store", "/vi/stores/no-such-store"]) {
      const response = await fetchPage(path);
      expect(response.status(), path).toBe(404);
      expect(await response.text(), path).toContain("noindex");
    }
  });

  test("titles carry the place people search for", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const firstOf = (pattern: RegExp) =>
      entries.find((entry) => pattern.test(entry.path))?.path;
    const PLACE = /Hobart|Tasmania|Sandy Bay|Kingston|Howrah|Glebe Hill|Sorell/;

    for (const path of [
      "/",
      "/menu",
      "/catering",
      "/wholesale",
      "/wholesale/landing-shop",
      "/franchise",
      "/stores",
      "/promotions",
      firstOf(/^\/stores\/[^/?]+$/),
      firstOf(/^\/menu\?category=/),
      firstOf(/^\/menu\/[^/?]+$/),
      firstOf(/^\/catering\/[^/?]+$/),
    ]) {
      expect(path, "sitemap entry for a keyword page").toBeTruthy();
      const html = await (await fetchPage(path!)).text();
      const title = firstMatch(html, /<title>([^<]*)<\/title>/) ?? "";
      // The brand suffix itself contains "Tasmania": check what comes before it.
      const ownTitle = title.replace(BRAND, "");
      expect(ownTitle, `${path} title "${title}"`).toMatch(PLACE);
    }
  });

  test("social tags are complete on shared pages", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const firstOf = (pattern: RegExp) =>
      entries.find((entry) => pattern.test(entry.path))?.path;

    for (const path of [
      "/",
      "/catering",
      firstOf(/^\/stores\/[^/?]+$/),
      firstOf(/^\/menu\/[^/?]+$/),
    ]) {
      expect(path, "sitemap entry for a shared page").toBeTruthy();
      const html = await (await fetchPage(path!)).text();
      for (const property of [
        "og:title",
        "og:description",
        "og:site_name",
        "og:locale",
        "og:type",
      ]) {
        expect(
          firstMatch(html, new RegExp(`<meta property="${property}" content="([^"]*)"`)),
          `${path} ${property}`,
        ).toBeTruthy();
      }
      for (const name of ["twitter:card", "twitter:title", "twitter:image"]) {
        expect(
          firstMatch(html, new RegExp(`<meta name="${name}" content="([^"]*)"`)),
          `${path} ${name}`,
        ).toBeTruthy();
      }
    }
  });

  test("marketing tags are not in the server HTML before consent", async ({ fetchPage }) => {
    for (const path of ["/", "/menu", "/checkout"]) {
      const html = await (await fetchPage(path)).text();
      for (const tracker of [
        "googletagmanager.com/gtag/js",
        "connect.facebook.net",
        "googleadservices.com",
      ]) {
        expect(html, `${path} must not load ${tracker} before consent`).not.toContain(
          tracker,
        );
      }
    }
  });

  test("private and search pages are noindex", async ({ fetchPage }) => {
    for (const path of [
      "/member",
      "/vi/member",
      "/checkout",
      "/order-tracking",
      "/wholesale/shop",
      "/wholesale/orders",
      "/menu?q=pho",
    ]) {
      const response = await fetchPage(path);
      expect(response.status(), path).toBeLessThan(400);
      const robots = firstMatch(
        await response.text(),
        /<meta name="robots" content="([^"]*)"/,
      );
      expect(robots ?? "", `${path} robots meta`).toContain("noindex");
    }
  });

  test("unknown URLs return 404 and are noindex", async ({ fetchPage }) => {
    for (const path of ["/this-page-does-not-exist", "/vi/khong-ton-tai"]) {
      const response = await fetchPage(path);
      expect(response.status(), path).toBe(404);
      expect(await response.text(), path).toContain("noindex");
    }
  });

  test("legacy URLs redirect permanently", async ({ fetchPage }) => {
    const redirects: Array<[string, string]> = [
      ["/wholesale-shop", "/wholesale/landing-shop"],
      ["/portals", "/member"],
      ["/portals/anything", "/member"],
      ["/user-portal", "/member"],
      ["/user-dashboard", "/member"],
      ["/wholesale-member-portal", "/member"],
      ["/wholesale-member-dashboard", "/member"],
      ["/order-feedback", "/order-tracking"],
    ];

    for (const [from, to] of redirects) {
      const response = await fetchPage(from, { maxRedirects: 0 });
      expect(response.status(), from).toBe(308);
      expect(toPath(new URL(response.headers().location, "http://x").href), from).toBe(to);
    }
  });

  test("numeric menu item URLs redirect to the slug URL", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const slugPath = entries.find((entry) =>
      /^\/menu\/(?!\d+$)[^/?]+$/.test(entry.path),
    )?.path;
    test.skip(!slugPath, "no menu item with a slug in the sitemap");

    // The item record (id + slug) is in the page's serialized props.
    const html = await (await fetchPage(slugPath!)).text();
    const id = html.match(/\\"item\\":\{\\"id\\":(\d+),/)?.[1];
    test.skip(!id, "could not read the item id from the page payload");

    for (const prefix of ["", "/vi"]) {
      const response = await fetchPage(`${prefix}/menu/${id}`, {
        maxRedirects: 0,
      });
      expect(response.status()).toBe(308);
      expect(
        toPath(new URL(response.headers().location, "http://x").href),
      ).toBe(`${prefix}${slugPath}`);
    }
  });

  test("numeric catering item URLs open the page with its slug URL as canonical", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const slugPath = entries.find((entry) =>
      /^\/catering\/(?!\d+$)[^/?]+$/.test(entry.path),
    )?.path;
    test.skip(!slugPath, "no catering item with a slug in the sitemap");

    // Not redirected: a redirect would drop the UTM tags of old Facebook links.
    const product = jsonLdNodes(await (await fetchPage(slugPath!)).text()).find(
      (node) => node["@type"] === "Product",
    );
    const id = String(product?.sku ?? "");
    test.skip(!/^\d+$/.test(id), "could not read the item id (Product sku)");

    const response = await fetchPage(`/catering/${id}`, { maxRedirects: 0 });
    expect(response.status()).toBe(200);
    const canonical = firstMatch(await response.text(), /<link rel="canonical" href="([^"]+)"/);
    expect(canonical && toPath(canonical)).toBe(slugPath);
  });

  test("renamed blog posts redirect to their new address", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    // Renamed by supabase/migrations/20261211120000_seo_slugs_and_dates.sql.
    const renamed: Array<[string, string]> = [
      [
        "/news/saigon-express-proudly-supports-hobart-city-f-c",
        "/news/saigon-express-proudly-supports-hobart-city-fc",
      ],
      [
        "/news/saigon-express-featured-among-hobart-s-best-vietnamese-b-nh-m",
        "/news/saigon-express-featured-among-hobarts-best-vietnamese-banh-mi",
      ],
    ];
    const live = renamed.filter(([, to]) => entries.some((entry) => entry.path === to));
    test.skip(live.length === 0, "the renamed posts are not in this database");

    for (const [from, to] of live) {
      const response = await fetchPage(from, { maxRedirects: 0 });
      expect(response.status(), from).toBe(308);
      expect(toPath(new URL(response.headers().location, "http://x").href), from).toBe(to);
    }
  });

  test("the blog feed lists sitemap articles and pages link to it", async ({ fetchPage }) => {
    const entries = await fetchSitemap(fetchPage);
    const paths = new Set(entries.map((entry) => entry.path));

    const response = await fetchPage("/rss.xml");
    expect(response.status()).toBe(200);
    expect(response.headers()["content-type"]).toContain("application/rss+xml");
    const xml = await response.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, block]) => block);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      const link = item.match(/<link>([^<]+)<\/link>/)?.[1] ?? "";
      expect(paths, `feed item ${link} is in the sitemap`).toContain(toPath(link));
      expect(item, `feed item ${link} pubDate`).toMatch(/<pubDate>\w{3}, \d{2} \w{3} \d{4} [\d:]{8} GMT<\/pubDate>/);
    }

    for (const path of ["/news", entries.find((entry) => ARTICLE_PATTERN.test(entry.path))?.path]) {
      expect(path, "a page that links the feed").toBeTruthy();
      const html = await (await fetchPage(path!)).text();
      const feedLink = html.match(/<link[^>]*type="application\/rss\+xml"[^>]*>/)?.[0] ?? "";
      expect(feedLink, `${path} links the RSS feed`).toMatch(/href="[^"]*\/rss\.xml"/);
    }
  });

  test("the sitemap lists photos with XML-safe URLs", async ({ fetchPage }) => {
    const xml = await (await fetchPage("/sitemap.xml")).text();
    const images = [...xml.matchAll(/<image:loc>([^<]*)<\/image:loc>/g)].map(([, url]) => url);
    expect(images.length, "sitemap has <image:loc> entries").toBeGreaterThan(0);
    for (const url of images) {
      expect(url, "an & in an image URL is escaped").not.toMatch(/&(?!amp;|lt;|gt;|quot;|apos;)/);
      expect(() => new URL(url.replace(/&amp;/g, "&")), url).not.toThrow();
    }
  });

  test("out-of-range catalog pages redirect instead of erroring", async ({ fetchPage }) => {
    const response = await fetchPage("/menu?page=9999", { maxRedirects: 0 });
    expect([307, 308]).toContain(response.status());
    expect(
      toPath(new URL(response.headers().location, "http://x").href),
    ).toBe("/menu");
  });

  test("robots.txt allows crawling and points to the sitemap", async ({ fetchPage }) => {
    const robots = await (await fetchPage("/robots.txt")).text();
    expect(robots).toMatch(/Sitemap: https?:\/\/\S+\/sitemap\.xml/);
    expect(robots).toContain("Disallow: /api/");
    for (const path of ["/member", "/checkout", "/order-tracking"]) {
      // Blocking these in robots.txt would hide their noindex tag.
      expect(robots).not.toContain(`Disallow: ${path}`);
    }
  });
});
