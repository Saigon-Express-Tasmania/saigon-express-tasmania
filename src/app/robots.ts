import type { MetadataRoute } from "next";
import { CANONICAL_SITE_ORIGIN } from "@/lib/site-origin";

/**
 * https://saigonexpress.com.au/robots.txt
 *
 * Private pages (member portal, checkout, order tracking) are deliberately not
 * disallowed here: they carry `noindex`, which crawlers can only see if they
 * are allowed to fetch the page.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "*",
        allow: "/",
        disallow: ["/api/"],
      },
    ],
    host: CANONICAL_SITE_ORIGIN,
    sitemap: `${CANONICAL_SITE_ORIGIN}/sitemap.xml`,
  };
}
