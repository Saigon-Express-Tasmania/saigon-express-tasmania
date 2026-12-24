import type { AbstractIntlMessages } from "next-intl";

/**
 * Which translations are sent to the browser.
 *
 * Client components read their text from the messages passed to
 * `NextIntlClientProvider`, and whatever the root layout passes is written
 * into the HTML of every page. So the layout sends only what the shared parts
 * of the site need (header, footer, carts, dialogs), and a page that has copy
 * of its own adds it with `<PageMessages>`.
 *
 * When a new view reads a namespace (say `Something`) with `useTranslations`:
 * - used on one page or one family of pages: add the namespace to
 *   `PAGE_MESSAGE_NAMESPACES` and wrap that page in
 *   `<PageMessages locale={locale} namespaces={["Something"]}>`;
 * - used by the header, footer or a component shown on many pages: do
 *   nothing, it is sent with every page.
 *
 * `tests/client-messages.test.ts` fails when a page's view reads a page
 * namespace its page does not send.
 */
export const PAGE_MESSAGE_NAMESPACES = [
  "Careers",
  "Catering",
  "CateringItem",
  "Checkout",
  "CheckoutSuccess",
  "Contact",
  "FAQ",
  "Franchise",
  "GetTheApp",
  "Jobs",
  "News",
  "OrderTrackingDetails",
  "OrderTrackingFront",
  "OurStory",
  "Promotions",
  "StorePage",
  "Wholesale",
  "WholesaleShop",
] as const;

export type PageMessageNamespace = (typeof PAGE_MESSAGE_NAMESPACES)[number];

/** Read with `getTranslations` on the server only (titles and descriptions). */
const SERVER_ONLY_NAMESPACES = ["Metadata"] as const;

/**
 * `Home` is rendered on the server; in the browser only the header and footer
 * read from it, and only these parts.
 */
const HOME_CLIENT_KEYS = ["portals", "footer"] as const;

const NOT_SHARED = new Set<string>([
  ...PAGE_MESSAGE_NAMESPACES,
  ...SERVER_ONLY_NAMESPACES,
]);

/** The messages every page sends: everything except page and server-only namespaces. */
export function sharedClientMessages(
  messages: AbstractIntlMessages,
): AbstractIntlMessages {
  const shared: AbstractIntlMessages = {};
  for (const [namespace, value] of Object.entries(messages)) {
    if (NOT_SHARED.has(namespace)) continue;
    shared[namespace] = value;
  }

  const home = messages.Home;
  if (home && typeof home === "object") {
    const homeMessages = home as AbstractIntlMessages;
    const clientHome: AbstractIntlMessages = {};
    for (const key of HOME_CLIENT_KEYS) {
      if (key in homeMessages) clientHome[key] = homeMessages[key];
    }
    shared.Home = clientHome;
  }

  return shared;
}

/** The given page namespaces, as they are in `messages`. */
export function pickPageMessages(
  messages: AbstractIntlMessages,
  namespaces: readonly PageMessageNamespace[],
): AbstractIntlMessages {
  const picked: AbstractIntlMessages = {};
  for (const namespace of namespaces) {
    if (namespace in messages) picked[namespace] = messages[namespace];
  }
  return picked;
}
