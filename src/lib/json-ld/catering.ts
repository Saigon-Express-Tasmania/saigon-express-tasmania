import { cateringItemDetailPath } from "@/lib/catering-item-routes";
import { parseCateringPrice } from "@/lib/catering-price";
import { SEO_SITE_NAME, absoluteUrl } from "@/lib/seo-metadata";
import type { CateringPack } from "@/lib/supabase/catering-packs";
import { absoluteImageUrl, publisherNode } from "./shared";

function packImages(pack: CateringPack): string[] {
  const urls = [pack.img, ...pack.moreImages.map((image) => image.lg)].filter(
    (url): url is string => Boolean(url?.trim()),
  );
  return Array.from(new Set(urls)).map(absoluteImageUrl);
}

/** All parsable prices of a pack: the base price plus each size tier. */
function packPrices(pack: CateringPack): number[] {
  return [pack.price, ...pack.prices.map((tier) => tier.price)]
    .map((price) => parseCateringPrice(price))
    .filter((price): price is number => price != null);
}

/**
 * Facebook `product:*` Open Graph tags for a catering item, so the page can
 * feed a Meta catalogue and dynamic ads. The price is left out when the page
 * shows none ("quote on request").
 */
export function buildCateringProductOpenGraph(
  pack: CateringPack,
): Record<string, string | null> {
  const prices = packPrices(pack);
  return {
    "product:brand": SEO_SITE_NAME,
    "product:retailer_item_id": String(pack.id),
    "product:category": pack.category || null,
    "product:condition": "new",
    "product:availability": pack.isAvailable ? "in stock" : "out of stock",
    "product:price:amount":
      prices.length > 0 ? Math.min(...prices).toFixed(2) : null,
    "product:price:currency": prices.length > 0 ? "AUD" : null,
  };
}

/**
 * schema.org `Product` for a catering item. The offer is only emitted when a
 * numeric price is shown on the page ("quote on request" items have none).
 */
export function buildCateringProductNode(pack: CateringPack, locale: string) {
  const url = absoluteUrl(cateringItemDetailPath(pack), locale);
  const images = packImages(pack);
  const prices = packPrices(pack);
  const availability = pack.isAvailable
    ? "https://schema.org/InStock"
    : "https://schema.org/OutOfStock";
  const description = pack.description?.trim();

  const offers =
    prices.length === 0
      ? null
      : prices.length === 1
        ? {
            "@type": "Offer",
            price: prices[0].toFixed(2),
            priceCurrency: "AUD",
            availability,
            url,
            seller: publisherNode(),
          }
        : {
            "@type": "AggregateOffer",
            lowPrice: Math.min(...prices).toFixed(2),
            highPrice: Math.max(...prices).toFixed(2),
            offerCount: prices.length,
            priceCurrency: "AUD",
            availability,
            url,
            seller: publisherNode(),
          };

  return {
    "@type": "Product",
    "@id": `${url}#product`,
    name: pack.name,
    url,
    sku: String(pack.id),
    category: pack.category,
    brand: { "@type": "Brand", name: SEO_SITE_NAME },
    ...(description ? { description } : {}),
    ...(images.length > 0 ? { image: images } : {}),
    ...(offers ? { offers } : {}),
  };
}
