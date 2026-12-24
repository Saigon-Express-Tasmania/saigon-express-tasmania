import { LOGO_URL } from "@/lib/site-images";
import { CANONICAL_SITE_ORIGIN as SITE_ORIGIN } from "@/lib/site-origin";
import {
  SEO_BRAND,
  SEO_CONTACT_EMAIL,
  SEO_CONTACT_PHONE,
  SEO_SITE_NAME,
  absoluteUrl,
} from "@/lib/seo-metadata";
import {
  storeDirectionsUrl,
  storePageInfo,
} from "@/lib/store-pages";
import type { MenuItem } from "@/contexts/CartContext";
import type { StoreLocation } from "@/types";
import { buildMenuItemNode, menuReference } from "./menu";
import {
  ORG_ID,
  WEBSITE_ID,
  buildBreadcrumbList,
  schemaGraph,
  schemaLanguage,
  type BreadcrumbItem,
} from "./shared";

/** Anchor of a store card on `/stores` (see `views/StoreFinder.tsx`). */
export function storeAnchorId(storeId: number | string): string {
  return `store-${storeId}`;
}

export type HomeJsonLdOptions = {
  locale?: string;
  /** Admin-editable site settings (`settings` table). */
  settings?: Record<string, string>;
  /** The best sellers section as the page shows it: its heading and dishes. */
  bestSellers?: { name: string; items: MenuItem[] };
};

function setting(
  settings: Record<string, string> | undefined,
  key: string,
): string | null {
  return settings?.[key]?.trim() || null;
}

const ORGANIZATION_ADDRESS = {
  "@type": "PostalAddress" as const,
  streetAddress: "Level 2, 86 Collins St",
  addressLocality: "Hobart",
  addressRegion: "TAS",
  postalCode: "7000",
  addressCountry: "AU",
};

const SOCIAL_PROFILES = [
  "https://www.facebook.com/saigonexpresstasmania",
  "https://www.instagram.com/saigonexpresstas",
] as const;

const SCHEMA_DAYS: Record<string, string> = {
  mon: "Monday",
  tue: "Tuesday",
  wed: "Wednesday",
  thu: "Thursday",
  fri: "Friday",
  sat: "Saturday",
  sun: "Sunday",
};

const HOME_HERO_IMAGE = `${SITE_ORIGIN}/manus-storage/saigo_express__hero_Native_5d9afb69.webp`;

type PostalAddress = {
  "@type": "PostalAddress";
  streetAddress: string;
  addressLocality: string;
  addressRegion: string;
  postalCode?: string;
  addressCountry: string;
};

type OpeningHoursSpecification = {
  "@type": "OpeningHoursSpecification";
  dayOfWeek: string[];
  opens: string;
  closes: string;
};

/** "11:00 AM", "8pm" or "17:30" → "HH:MM"; `null` if it is not a time. */
function to24Hour(time: string): string | null {
  const match = time.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(AM|PM)?$/i);
  if (!match) {
    return null;
  }

  let hour = Number.parseInt(match[1] ?? "0", 10);
  const minute = match[2] ?? "00";
  const period = match[3]?.toUpperCase();

  if (period === "PM" && hour !== 12) {
    hour += 12;
  }
  if (period === "AM" && hour === 12) {
    hour = 0;
  }
  if (hour > 23 || Number(minute) > 59) {
    return null;
  }

  return `${hour.toString().padStart(2, "0")}:${minute}`;
}

function parseTimeRange(range: string): { opens: string; closes: string } | null {
  const [opensRaw, closesRaw] = range.split(/[-–]/).map((part) => part.trim());
  const opens = opensRaw ? to24Hour(opensRaw) : null;
  const closes = closesRaw ? to24Hour(closesRaw) : null;
  if (!opens || !closes) {
    return null;
  }

  // Closing before opening is only real for a late night ("6 PM - 2 AM").
  // "11:00 PM - 8:00 PM" is a typo for AM: leave those days out rather than
  // give Google wrong hours.
  if (closes <= opens && closes > "06:00") {
    return null;
  }

  return { opens, closes };
}

function parseOpeningHours(hours: string | null): OpeningHoursSpecification[] {
  if (!hours) {
    return [];
  }

  try {
    const parsed = JSON.parse(hours) as Record<string, string>;
    const grouped = new Map<string, string[]>();

    for (const [dayKey, range] of Object.entries(parsed)) {
      const dayOfWeek = SCHEMA_DAYS[dayKey];
      if (!dayOfWeek || !range?.trim()) {
        continue;
      }

      const days = grouped.get(range) ?? [];
      days.push(dayOfWeek);
      grouped.set(range, days);
    }

    const specifications: OpeningHoursSpecification[] = [];

    for (const [range, dayOfWeek] of grouped.entries()) {
      const times = parseTimeRange(range);
      if (!times) {
        continue;
      }

      specifications.push({
        "@type": "OpeningHoursSpecification",
        dayOfWeek,
        opens: times.opens,
        closes: times.closes,
      });
    }

    return specifications;
  } catch {
    return [];
  }
}

/**
 * "95 Liverpool Street, Hobart TAS 7000" → street, locality and postcode.
 * The locality is read from the address: a store's `suburb` can be a display
 * name ("Hobart CBD") rather than the postal locality ("Hobart").
 */
export function buildPostalAddress(
  address: string,
  suburb: string | null,
): PostalAddress {
  const trimmed = address.trim();
  const parts = trimmed.match(
    /^(.*\S)\s*,\s*([^,]+?)\s+(?:TAS(?:MANIA)?\s+)?(\d{4})$/i,
  );

  if (parts) {
    return {
      "@type": "PostalAddress",
      streetAddress: parts[1] ?? trimmed,
      addressLocality: parts[2] ?? suburb ?? "Tasmania",
      addressRegion: "TAS",
      ...(parts[3] ? { postalCode: parts[3] } : {}),
      addressCountry: "AU",
    };
  }

  const postalCode = trimmed.match(/\b(\d{4})$/)?.[1];
  return {
    "@type": "PostalAddress",
    streetAddress: trimmed,
    addressLocality: suburb ?? "Tasmania",
    addressRegion: "TAS",
    ...(postalCode ? { postalCode } : {}),
    addressCountry: "AU",
  };
}

/** Where the business trades: the phrase people add to a search. */
const AREA_SERVED = [
  { "@type": "City", name: "Hobart" },
  { "@type": "State", name: "Tasmania" },
];

function buildOrganizationNode(settings?: Record<string, string>) {
  const socialProfiles = [
    setting(settings, "facebook_page_link"),
    setting(settings, "instagram_page_link"),
  ].filter((url): url is string => url != null);

  return {
    "@type": "Organization",
    "@id": ORG_ID,
    name: SEO_SITE_NAME,
    alternateName: [SEO_BRAND, "Saigon Express Hobart"],
    url: `${SITE_ORIGIN}/`,
    logo: `${SITE_ORIGIN}${LOGO_URL}`,
    image: HOME_HERO_IMAGE,
    description:
      "Vietnamese restaurants and takeaway in Hobart and across Tasmania, serving pho, banh mi and rice paper rolls, with online ordering, catering, wholesale food supply and franchise opportunities.",
    areaServed: AREA_SERVED,
    telephone: setting(settings, "contact_us_phone_number") ?? SEO_CONTACT_PHONE,
    email: setting(settings, "contact_us_email") ?? SEO_CONTACT_EMAIL,
    address: ORGANIZATION_ADDRESS,
    sameAs: socialProfiles.length > 0 ? socialProfiles : [...SOCIAL_PROFILES],
    offers: [
      {
        "@type": "Offer",
        name: "Restaurant Franchise Opportunities",
        description:
          "Join the Saigon Express family with our Tasmanian restaurant franchise portal.",
        url: `${SITE_ORIGIN}/franchise`,
      },
      {
        "@type": "Offer",
        name: "Vietnamese Food Wholesale",
        description:
          "Premium wholesale Asian ingredients and Vietnamese food products.",
        url: `${SITE_ORIGIN}/wholesale`,
      },
      {
        "@type": "Offer",
        name: "Vietnamese Event Catering",
        description:
          "Authentic Vietnamese party packs, fresh rolls, and custom catering menus.",
        url: `${SITE_ORIGIN}/catering`,
      },
    ],
  };
}

function buildWebsiteNode(locale: string) {
  return {
    "@type": "WebSite",
    "@id": WEBSITE_ID,
    url: `${SITE_ORIGIN}/`,
    name: SEO_BRAND,
    inLanguage: schemaLanguage(locale),
    publisher: {
      "@id": ORG_ID,
    },
    potentialAction: {
      "@type": "OrderAction",
      target: {
        "@type": "EntryPoint",
        urlTemplate: absoluteUrl("/menu", locale),
        inLanguage: locale,
        actionPlatform: [
          "http://schema.org/DesktopWebPlatform",
          "http://schema.org/IOSPlatform",
          "http://schema.org/AndroidPlatform",
        ],
      },
      deliveryMethod: [
        "http://purl.org/goodrelations/v1#DeliveryModePickUp",
        "http://purl.org/goodrelations/v1#DeliveryModeOwnFleet",
      ],
    },
  };
}

export function buildRestaurantNode(location: StoreLocation, locale = "en") {
  const openingHoursSpecification = parseOpeningHours(location.hours);
  const postalAddress = buildPostalAddress(location.address, location.suburb);
  const page = storePageInfo(location);
  const orderUrl = location.deliveryUrl?.trim();

  return {
    "@type": "Restaurant",
    "@id": `${SITE_ORIGIN}/#location-${location.id}`,
    name: page.displayName,
    image: HOME_HERO_IMAGE,
    url: absoluteUrl(page.path, locale),
    parentOrganization: {
      "@id": ORG_ID,
    },
    servesCuisine: [
      "Vietnamese",
      "Asian",
      ...(page.halal ? ["Halal"] : []),
      "Vegetarian",
    ],
    priceRange: "$",
    // `menu` is the URL Google documents for restaurants; `hasMenu` names the
    // Menu node on that page, whose sections list every dish.
    menu: absoluteUrl("/menu", locale),
    hasMenu: menuReference(locale),
    hasMap: storeDirectionsUrl(location),
    areaServed: [page.area, ...page.nearbySuburbs].map((name) => ({
      "@type": "Place",
      name: `${name}, Tasmania`,
    })),
    ...(orderUrl
      ? {
          potentialAction: {
            "@type": "OrderAction",
            target: {
              "@type": "EntryPoint",
              urlTemplate: orderUrl,
              actionPlatform: [
                "http://schema.org/DesktopWebPlatform",
                "http://schema.org/MobileWebPlatform",
              ],
            },
            deliveryMethod: [
              "http://purl.org/goodrelations/v1#DeliveryModePickUp",
              "http://purl.org/goodrelations/v1#DeliveryModeOwnFleet",
            ],
          },
        }
      : {}),
    ...(location.phone ? { telephone: location.phone } : {}),
    ...(location.email ? { email: location.email } : {}),
    address: postalAddress,
    ...(location.lat && location.lng
      ? {
          geo: {
            "@type": "GeoCoordinates",
            latitude: location.lat,
            longitude: location.lng,
          },
        }
      : {}),
    ...(openingHoursSpecification.length > 0
      ? { openingHoursSpecification }
      : {}),
  };
}

/**
 * The homepage's best sellers as a list of dishes, each with its own page,
 * photo and description: the signature dishes, named for search engines.
 */
function buildBestSellersNode(
  bestSellers: HomeJsonLdOptions["bestSellers"],
  locale: string,
) {
  if (!bestSellers || bestSellers.items.length === 0) return null;

  // "https://…/#best-sellers" in English, "https://…/vi#best-sellers" in Vietnamese.
  const home = absoluteUrl("/", locale);
  return {
    "@type": "ItemList",
    "@id": `${home === SITE_ORIGIN ? `${home}/` : home}#best-sellers`,
    name: `${SEO_SITE_NAME}: ${bestSellers.name}`,
    numberOfItems: bestSellers.items.length,
    itemListElement: bestSellers.items.map((item, index) => ({
      "@type": "ListItem",
      position: index + 1,
      item: buildMenuItemNode(item, locale),
    })),
  };
}

export function buildHomeJsonLd(
  storeLocations: StoreLocation[],
  { locale = "en", settings, bestSellers }: HomeJsonLdOptions = {},
) {
  const restaurants = storeLocations
    .filter((location) => location.isActive)
    .map((location) => buildRestaurantNode(location, locale));
  const bestSellersNode = buildBestSellersNode(bestSellers, locale);

  return {
    "@context": "https://schema.org",
    "@graph": [
      buildOrganizationNode(settings),
      buildWebsiteNode(locale),
      ...restaurants,
      ...(bestSellersNode ? [bestSellersNode] : []),
    ],
  };
}

/** One store's Restaurant node plus the page's breadcrumb trail. */
export function buildStorePageJsonLd(
  location: StoreLocation,
  locale: string,
  breadcrumbs: BreadcrumbItem[],
) {
  return schemaGraph(
    buildRestaurantNode(location, locale),
    buildBreadcrumbList(breadcrumbs, locale),
  );
}

/** Restaurant nodes for the store finder page. */
export function buildStoresJsonLd(
  storeLocations: StoreLocation[],
  locale: string,
) {
  return {
    "@context": "https://schema.org",
    "@graph": storeLocations
      .filter((location) => location.isActive)
      .map((location) => buildRestaurantNode(location, locale)),
  };
}
