/**
 * Can a customer order everything on the catering menu?
 *
 * Loads the live catering menu with the website's own code, builds each order
 * the way the customer's browser does (cart line, review form, request body),
 * and runs it through the checks the Edge Functions make before they save an
 * order. Nothing is written: no order, no email, no Stripe session.
 *
 * Paid items go to the `checkout` function (Stripe). Items with no fixed price
 * (the platters with sizes) go to `catering-order` as a quote request; one such
 * item in the cart sends the whole cart that way, as on the website.
 *
 * Needs .env.local: NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
 * and SUPABASE_SERVICE_ROLE_KEY. Run with `npm run test:catering`.
 */
import { describe, expect, it } from "vitest";

// What the website runs.
import {
  cateringCartCheckoutLine,
  type CateringCartItem,
} from "@/contexts/CateringCartContext";
import { cateringPackToCustomiseItem } from "@/lib/catering-customise-item";
import {
  buildCateringOrderReviewForGuest,
  cateringBillingFromShippingForm,
  serializeCateringOrderReviewForPlacement,
  validateCateringOrderReview,
  withCateringOrderTotals,
} from "@/lib/catering-order-review";
import { isCateringCartTotalEstimated, parseCateringPrice } from "@/lib/catering-price";
import {
  formatDeliveryPostalCode,
  resolveSelfDeliveryShippingFee,
} from "@/lib/delivery-cities";
import type { CommerceTaxSettings } from "@/lib/gst";
import {
  buildCustomisationGroups,
  computeExtraPrice,
  getEffectiveMinOptions,
  getMissingRequiredOptionGroups,
  initialSelections,
  resolveOptionGroupsForProduct,
  type ItemCustomisation,
  type OptionGroup,
} from "@/lib/product-customizations";
import { attributionFromSearchParams } from "@/lib/order-attribution";
import { minimumDeliveryFee } from "@/lib/self-delivery-fee";
import {
  getCateringPacks,
  type CateringPack,
  type CateringTierPrice,
} from "@/lib/supabase/catering-packs";
import { getCategoriesByKind } from "@/lib/supabase/categories";
import { getDeliveryCities } from "@/lib/supabase/delivery-cities";
import { getProductCustomizationsCatalog } from "@/lib/supabase/product-customizations";
import {
  getGstTaxRate,
  getIsGstInclusive,
  getSelfDeliveryFee,
  getSettings,
} from "@/lib/supabase/settings";
import { getActiveStoreLocations } from "@/lib/supabase/store-locations";
import type { CateringOrderReviewForm } from "@/types/CateringOrderReview";
import type { DeliveryCity } from "@/types";

// What the Edge Functions run.
import { validateCateringCatalogUnitPrices } from "../supabase/functions/_shared/catering-catalog-price.ts";
import { validateCateringOrderInput } from "../supabase/functions/_shared/catering-order.ts";
import {
  validateOrderCheckoutInput,
  type OrderCheckoutItem,
} from "../supabase/functions/_shared/order.ts";
import {
  NO_ORDER_ATTRIBUTION,
  type OrderAttribution,
} from "../supabase/functions/_shared/order-attribution.ts";
import {
  assertCateringShippingFeeMatches,
  resolveCateringShippingFee,
} from "../supabase/functions/_shared/self-delivery-fee-settings.ts";
import { createServiceClient } from "../supabase/functions/_shared/supabase.ts";

// ---------------------------------------------------------------------------
// The live menu, as the website loads it
// ---------------------------------------------------------------------------

const [packs, categories, optionCatalog, deliveryCities, selfDeliveryFee, settings, stores] =
  await Promise.all([
    getCateringPacks(),
    getCategoriesByKind("catering"),
    getProductCustomizationsCatalog(),
    getDeliveryCities(),
    getSelfDeliveryFee(),
    getSettings(),
    getActiveStoreLocations(),
  ]);

const tax: CommerceTaxSettings = {
  isGstInclusive: getIsGstInclusive(settings),
  gstTaxRate: getGstTaxRate(settings),
};
const totalsOptions = { tax, deliveryCities, selfDeliveryFee };
const server = createServiceClient();

// The catering pages key category options by category name
// (ProductCustomizationsProvider with categoryKey="name", kind="catering").
const categoryOptionIds = new Map(
  categories.map((category) => [category.name, category.customizationIds ?? []]),
);

function optionGroupsFor(pack: CateringPack, unitPrice: number): OptionGroup[] {
  const item = cateringPackToCustomiseItem(pack, unitPrice);
  return resolveOptionGroupsForProduct(
    optionCatalog,
    item,
    categoryOptionIds.get(item.category) ?? [],
    "catering",
  );
}

// ---------------------------------------------------------------------------
// Cart lines: every size and every option a customer can pick
// ---------------------------------------------------------------------------

type MenuChoice = {
  name: string;
  pack: CateringPack;
  tier: CateringTierPrice | null;
  unitPrice: number;
  groups: OptionGroup[];
  selections: Record<string, string[]> | null;
};

/** Options the page starts with, plus the first options of any group that must be chosen. */
function defaultSelections(groups: OptionGroup[]): Record<string, string[]> {
  const selections = initialSelections(groups);
  for (const group of groups) {
    const min = getEffectiveMinOptions(group);
    if ((selections[group.id] ?? []).length < min) {
      selections[group.id] = group.options.slice(0, min).map((option) => option.id);
    }
  }
  return selections;
}

function selectionsWith(
  groups: OptionGroup[],
  group: OptionGroup,
  optionId: string,
): Record<string, string[]> {
  const min = getEffectiveMinOptions(group);
  const others = group.options
    .map((option) => option.id)
    .filter((id) => id !== optionId)
    .slice(0, Math.max(0, min - 1));
  return {
    ...defaultSelections(groups),
    [group.id]: group.type === "single" ? [optionId] : [optionId, ...others],
  };
}

const menuChoices: MenuChoice[] = [];
/** Items the website does not sell online (no price): it asks for a quote instead. */
const notSoldOnline: string[] = [];

for (const pack of packs) {
  const tiers: (CateringTierPrice | null)[] = pack.prices.length > 0 ? pack.prices : [null];
  for (const tier of tiers) {
    // Catering.tsx / CateringItem.tsx: the line price is the size's price, else the item's.
    const unitPrice = parseCateringPrice(tier ? tier.price : pack.price);
    const label = tier ? `${pack.name} (${tier.size})` : pack.name;
    if (unitPrice == null) {
      notSoldOnline.push(`${label}: "${tier?.price ?? pack.price ?? ""}"`);
      continue;
    }

    const groups = optionGroupsFor(pack, unitPrice);
    if (groups.length === 0) {
      menuChoices.push({ name: label, pack, tier, unitPrice, groups, selections: null });
      continue;
    }

    menuChoices.push({
      name: `${label}, default options`,
      pack,
      tier,
      unitPrice,
      groups,
      selections: defaultSelections(groups),
    });
    for (const group of groups) {
      for (const option of group.options) {
        menuChoices.push({
          name: `${label}, ${group.title}: ${option.label}`,
          pack,
          tier,
          unitPrice,
          groups,
          selections: selectionsWith(groups, group, option.id),
        });
      }
    }
  }
}

/** CateringCartContext.addToCart, for one choice. */
function cartLine(choice: MenuChoice, qty = 1): CateringCartItem {
  const customisation: ItemCustomisation | undefined = choice.selections
    ? {
        selections: choice.selections,
        groups: buildCustomisationGroups(choice.groups, choice.selections),
        qty,
        note: "",
        extraPrice: computeExtraPrice(choice.groups, choice.selections),
      }
    : undefined;

  return {
    lineKey: `${choice.pack.id}:${choice.tier?.size ?? ""}:${choice.name}`,
    productId: choice.pack.id,
    productName: choice.pack.name,
    variantLabel: choice.tier?.size?.trim() || null,
    qty: customisation?.qty ?? qty,
    unitPrice: choice.unitPrice,
    catalogUnitPrice: choice.pack.catalogUnitPrice,
    imageUrl: choice.pack.img,
    gstFree: false,
    customisation,
    addedAt: Date.now(),
  };
}

// ---------------------------------------------------------------------------
// The review form a guest fills in, and the request the website sends
// ---------------------------------------------------------------------------

const EVENT_DATE = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000)
  .toISOString()
  .slice(0, 10); // ReviewDatePicker stores yyyy-MM-dd

type Fulfilment = { pickupStoreId: number } | { suburb: DeliveryCity };

function guestReview(cart: CateringCartItem[], fulfilment: Fulfilment): CateringOrderReviewForm {
  let form: CateringOrderReviewForm = {
    ...buildCateringOrderReviewForGuest(cart, tax),
    customer_name: "Catering Test",
    customer_email: "catering-test@example.com",
    customer_phone: "0400 000 000",
    event_date: EVENT_DATE,
    guest_count: "20",
  };

  if ("pickupStoreId" in fulfilment) {
    form = {
      ...form,
      requested_fulfillment_method: "pick_up",
      requested_pick_up_store_id: fulfilment.pickupStoreId,
      billing_legal_name: "Catering Test",
      billing_address: "1 Test Street",
      billing_city: "Hobart",
      billing_postal_code: "7000",
    };
  } else {
    // DeliveryCitySelect fills the suburb name and the 4-digit postcode;
    // "Billing same as delivery" copies the address across.
    form = cateringBillingFromShippingForm({
      ...form,
      requested_fulfillment_method: "delivery",
      shipping_address: "1 Test Street",
      shipping_city: fulfilment.suburb.name,
      shipping_postal_code: formatDeliveryPostalCode(fulfilment.suburb.postalCode),
    });
  }

  // CateringShoppingCart works the totals out again just before it sends.
  return withCateringOrderTotals(form, cart, totalsOptions);
}

type PlacedOrder = {
  path: "checkout" | "catering-order";
  form: CateringOrderReviewForm;
  body: Record<string, unknown>;
};

/**
 * Every test customer arrives from a Facebook link post and accepted cookies,
 * so the website sends the landing page's tags with the order.
 */
const FACEBOOK_CAMPAIGN = "auto-2026-12-10-spring-rolls-to-share";
const landingAttribution = attributionFromSearchParams(
  new URLSearchParams(
    `utm_source=facebook&utm_medium=social&utm_campaign=${FACEBOOK_CAMPAIGN}&fbclid=IwAR0test`,
  ),
);
const SAVED_ATTRIBUTION: OrderAttribution = {
  utm_source: "facebook",
  utm_medium: "social",
  utm_campaign: FACEBOOK_CAMPAIGN,
  fbclid_present: true,
};

/** CateringShoppingCart: handleConfirmPayment (paid) or handlePlaceQuoteOrder (quote). */
function placeOrder(cart: CateringCartItem[], fulfilment: Fulfilment): PlacedOrder {
  const form = guestReview(cart, fulfilment);
  const problem = validateCateringOrderReview(form);
  if (problem) throw new Error(`The website would stop the customer: ${problem}`);

  const fields = serializeCateringOrderReviewForPlacement(form, tax);
  const items = cart.map((item) => cateringCartCheckoutLine(item));
  const isQuote = isCateringCartTotalEstimated(cart);
  const body = isQuote
    ? { mode: "test", ...fields, items, attribution: landingAttribution }
    : {
        mode: "test",
        orderType: "catering",
        origin: "http://localhost:3000",
        returnTo: "/catering",
        successReturnTo: "/catering",
        ...fields,
        items,
        attribution: landingAttribution,
      };

  return {
    path: isQuote ? "catering-order" : "checkout",
    form,
    // The body travels as JSON.
    body: JSON.parse(JSON.stringify(body)) as Record<string, unknown>,
  };
}

// ---------------------------------------------------------------------------
// The server's checks, in the order the Edge Functions make them
// ---------------------------------------------------------------------------

/** Both functions look up each product's SKU before they save the order lines. */
async function assertProductsCanBeSaved(items: { productId: number }[]): Promise<void> {
  const ids = [...new Set(items.map((item) => item.productId))];
  const { data, error } = await server.from("products").select("id, sku").in("id", ids);
  if (error) throw new Error(error.message);
  for (const id of ids) {
    const row = data?.find((entry) => Number(entry.id) === id);
    if (!row) throw new Error(`Product #${id} not found`);
    if (!String(row.sku ?? "").trim()) throw new Error(`Product #${id} is missing a SKU`);
  }
}

/** What Stripe charges: each line's unit price in cents times its quantity, plus delivery. */
function stripeChargeCents(items: OrderCheckoutItem[], shippingFee: number): number {
  const lines = items.reduce((sum, item) => sum + Math.round(item.unitPrice * 100) * item.qty, 0);
  return lines + (shippingFee > 0 ? Math.round(shippingFee * 100) : 0);
}

/**
 * checkout/index.ts: validateOrderCheckoutInput, then createOrderCheckoutSession
 * up to the point where it saves the draft order and opens the Stripe session.
 */
async function checkoutFunctionAccepts(body: Record<string, unknown>) {
  const input = validateOrderCheckoutInput(body);
  const shippingFee = input.financialDetails?.shipping_fee ?? 0;

  if (input.fulfillmentType === "pick_up" && shippingFee !== 0) {
    throw new Error("Pickup orders cannot include a delivery fee.");
  }
  await validateCateringCatalogUnitPrices(input.items);
  if (input.fulfillmentType !== "pick_up") {
    if (!input.shippingAddress) throw new Error("Delivery address is required");
    const expected = await resolveCateringShippingFee(
      server,
      input.shippingAddress.city,
      input.shippingAddress.postal_code,
    );
    assertCateringShippingFeeMatches(shippingFee, expected);
  }
  const grandTotal = input.financialDetails?.grand_total_inc_gst ?? 0;
  if (grandTotal <= 0) throw new Error("Order total must be greater than zero");
  await assertProductsCanBeSaved(input.items);

  return { input, grandTotal, shippingFee };
}

/**
 * catering-order/index.ts: validateCateringOrderInput, then
 * createPendingCateringOrder up to the point where it saves the order.
 */
async function cateringOrderFunctionAccepts(body: Record<string, unknown>) {
  const input = await validateCateringOrderInput(body);
  await validateCateringCatalogUnitPrices(input.items);
  await assertProductsCanBeSaved(input.items);
  if (Number.isNaN(Date.parse(`${input.eventDate}T09:00:00`))) {
    throw new Error("Please select a valid event date");
  }
  return { input };
}

async function serverAccepts(order: PlacedOrder): Promise<void> {
  if (order.path === "checkout") {
    const { input, grandTotal, shippingFee } = await checkoutFunctionAccepts(order.body);
    // The customer pays on Stripe exactly the total the website showed.
    expect(stripeChargeCents(input.items, shippingFee)).toBe(Math.round(grandTotal * 100));
    expect(input.attribution).toEqual(SAVED_ATTRIBUTION);
  } else {
    const { input } = await cateringOrderFunctionAccepts(order.body);
    expect(input.attribution).toEqual(SAVED_ATTRIBUTION);
  }
  expect(order.form.grand_total).toBeGreaterThan(0);
}

/** The input the order's function would save, for a body changed by a test. */
async function acceptedInput(order: PlacedOrder, body: Record<string, unknown>) {
  return order.path === "checkout"
    ? (await checkoutFunctionAccepts(body)).input
    : (await cateringOrderFunctionAccepts(body)).input;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

const pickupStore = stores[0];
const suburbsByDistance = deliveryCities
  .filter((city) => city.distanceKm != null)
  .sort((a, b) => (a.distanceKm ?? 0) - (b.distanceKm ?? 0));
const nearestSuburb = suburbsByDistance[0];
const farthestSuburb = suburbsByDistance[suburbsByDistance.length - 1];
const paidChoices = menuChoices.filter((choice) => !isCateringCartTotalEstimated([cartLine(choice)]));
const quoteChoices = menuChoices.filter((choice) => isCateringCartTotalEstimated([cartLine(choice)]));
const paidWithOptions =
  paidChoices.find((choice) => choice.selections && computeExtraPrice(choice.groups, choice.selections) > 0) ??
  paidChoices[0];

describe("the live catering menu", () => {
  it("loads, with items, suburbs and pickup stores", () => {
    expect(packs.length).toBeGreaterThan(0);
    expect(menuChoices.length).toBeGreaterThan(0);
    expect(deliveryCities.length).toBeGreaterThan(0);
    expect(pickupStore, "no active pickup store").toBeDefined();
    if (notSoldOnline.length > 0) {
      console.info(`Asks for a quote instead of selling online:\n  ${notSoldOnline.join("\n  ")}`);
    }
  });
});

describe("every item, size and option a customer can add", () => {
  it.concurrent.each(menuChoices.map((choice) => [choice.name, choice] as const))(
    "%s",
    async (_name, choice) => {
      if (choice.selections) {
        const missing = getMissingRequiredOptionGroups(choice.groups, choice.selections);
        expect(
          missing.map((group) => group.title),
          "a required option group has no options to pick, so the item cannot be added",
        ).toEqual([]);
      }
      await serverAccepts(placeOrder([cartLine(choice)], { pickupStoreId: pickupStore.id }));
    },
  );
});

describe("delivery fee for every suburb in the list", () => {
  const minimum = minimumDeliveryFee(selfDeliveryFee);

  it.concurrent.each(
    deliveryCities.map((city) => [`${city.name} ${formatDeliveryPostalCode(city.postalCode)}`, city] as const),
  )("%s", async (_name, city) => {
    const postcode = formatDeliveryPostalCode(city.postalCode);
    const websiteFee = resolveSelfDeliveryShippingFee(city.name, postcode, deliveryCities, selfDeliveryFee);
    const serverFee = await resolveCateringShippingFee(server, city.name, postcode);

    expect(websiteFee).toBeGreaterThanOrEqual(minimum);
    expect(() => assertCateringShippingFeeMatches(websiteFee, serverFee)).not.toThrow();
  });
});

describe("whole orders, placed the way a guest places them", () => {
  it("paid order, delivered to the nearest suburb (minimum fee)", async () => {
    const order = placeOrder([cartLine(paidWithOptions)], { suburb: nearestSuburb });
    expect(order.path).toBe("checkout");
    expect(order.form.shipping_fee).toBeGreaterThanOrEqual(minimumDeliveryFee(selfDeliveryFee));
    await serverAccepts(order);
  });

  it("paid order with several items, delivered to the farthest suburb", async () => {
    const cart = paidChoices.slice(0, 3).map((choice, index) => cartLine(choice, index + 1));
    const order = placeOrder(cart, { suburb: farthestSuburb });
    expect(order.path).toBe("checkout");
    await serverAccepts(order);
  });

  it("paid order, picked up from a store (no delivery fee)", async () => {
    const order = placeOrder([cartLine(paidWithOptions, 2)], { pickupStoreId: pickupStore.id });
    expect(order.path).toBe("checkout");
    expect(order.form.shipping_fee).toBe(0);
    await serverAccepts(order);
  });

  it.runIf(quoteChoices.length > 0)("quote order, delivered", async () => {
    const order = placeOrder([cartLine(quoteChoices[0], 2)], { suburb: nearestSuburb });
    expect(order.path).toBe("catering-order");
    await serverAccepts(order);
  });

  it.runIf(quoteChoices.length > 0)("quote order, picked up from a store (no delivery fee)", async () => {
    const order = placeOrder([cartLine(quoteChoices[0])], { pickupStoreId: pickupStore.id });
    expect(order.path).toBe("catering-order");
    expect(order.form.shipping_fee).toBe(0);
    await serverAccepts(order);
  });

  it.runIf(quoteChoices.length > 0 && paidChoices.length > 0)(
    "paid and quote items in one cart go as a quote, delivered to the farthest suburb",
    async () => {
      const cart = [cartLine(paidWithOptions), cartLine(quoteChoices[quoteChoices.length - 1])];
      const order = placeOrder(cart, { suburb: farthestSuburb });
      expect(order.path).toBe("catering-order");
      await serverAccepts(order);
    },
  );
});

describe("where the order came from (UTM tags)", () => {
  // One order down each path the website can send.
  const orders = [paidChoices[0], quoteChoices[0]]
    .filter((choice): choice is MenuChoice => choice !== undefined)
    .map((choice) => placeOrder([cartLine(choice)], { pickupStoreId: pickupStore.id }));

  it.each(orders.map((order) => [order.path, order] as const))(
    "%s: a tag the server cannot use is dropped, and the order still goes through",
    async (_path, order) => {
      const unusable: unknown[] = [
        { utmCampaign: "x".repeat(101), fbclidPresent: false },
        { utmSource: "<script>", utmMedium: "a/b", utmCampaign: "   " },
        "utm_source=facebook",
        ["facebook"],
        null,
      ];
      for (const attribution of unusable) {
        const input = await acceptedInput(order, { ...order.body, attribution });
        expect(input.attribution, JSON.stringify(attribution)).toEqual(NO_ORDER_ATTRIBUTION);
      }

      const partly = await acceptedInput(order, {
        ...order.body,
        attribution: { utmSource: " facebook ", utmCampaign: "bad/name", fbclidPresent: "true" },
      });
      expect(partly.attribution).toEqual({
        utm_source: "facebook",
        utm_medium: null,
        utm_campaign: null,
        fbclid_present: false,
      });
    },
  );

  it.each(orders.map((order) => [order.path, order] as const))(
    "%s: an order without tags (or without cookie consent) saves none",
    async (_path, order) => {
      const body = { ...order.body };
      delete body.attribution;
      const input = await acceptedInput(order, body);
      expect(input.attribution).toEqual(NO_ORDER_ATTRIBUTION);
    },
  );
});
