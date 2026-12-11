import { sendEmail } from "./send-email/index.ts";
import { isValidEmail } from "./send-email/parse-emails.ts";
import {
  GOOGLE_REVIEW_LINKS_KEY,
  parseGoogleReviewLinks,
  resolveGoogleReviewUrl,
} from "./google-review-links.ts";
import { createServiceClient } from "./supabase.ts";

/**
 * Thank-you email with a Google review link, sent to the customer from the admin
 * (when an order is marked completed, or by hand). The review link is the order's
 * restaurant's own link from the `google_review_links` setting, else its default.
 */

const ORDER_THANK_YOU_TEMPLATE = "order_thank_you";
const DEFAULT_SENDER_EMAIL = "info@saigonexpress.com.au";
const DEFAULT_SENDER_NAME = "Saigon Express Tasmania";
const DEFAULT_SITE_ORIGIN = "https://saigonexpress.com.au";
const DEFAULT_STORE_NAME = "Saigon Express";
const CONTACT_PHONE_SETTING = "contact_us_phone_number";
/** Internal store names look like "SGE CBD"; the website shows "Saigon Express CBD". */
const INTERNAL_STORE_NAME_PREFIX = /^SGE\s+/i;

const ORDER_COLUMNS =
  "id, status, customer_name, customer_email, store_id, requested_pick_up_store_id, thank_you_email_sent_at";

type OrderTable = "orders" | "archived_orders";

type ThankYouOrderRow = {
  id: number;
  status: string;
  customer_name: string | null;
  customer_email: string | null;
  store_id: number | null;
  requested_pick_up_store_id: number | null;
  thank_you_email_sent_at: string | null;
};

export type OrderThankYouEmailResult =
  | { status: "already_sent"; orderId: number; sentAt: string }
  | {
    status: "sent";
    orderId: number;
    sentAt: string;
    recipient: string;
    reviewUrl: string;
    storeName: string;
  };

/** An error the admin can act on; `status` is the HTTP status to answer with. */
export class ThankYouEmailError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
    this.name = "ThankYouEmailError";
  }
}

type ServiceClient = ReturnType<typeof createServiceClient>;

function getSiteOrigin(): string {
  const raw = Deno.env.get("SITE_URL") ??
    Deno.env.get("APP_URL") ??
    Deno.env.get("NEXT_PUBLIC_SITE_URL") ??
    DEFAULT_SITE_ORIGIN;
  return raw.replace(/\/$/, "");
}

function firstName(customerName: string | null): string {
  const first = customerName?.trim().split(/\s+/)[0] ?? "";
  return first || "there";
}

function publicStoreName(name: string | null | undefined): string {
  const trimmed = name?.trim() ?? "";
  if (!trimmed) return DEFAULT_STORE_NAME;
  return INTERNAL_STORE_NAME_PREFIX.test(trimmed)
    ? `${DEFAULT_STORE_NAME} ${trimmed.replace(INTERNAL_STORE_NAME_PREFIX, "").trim()}`
    : trimmed;
}

/** The restaurant the order belongs to: same rule as the other order emails. */
function resolveOrderStoreId(order: ThankYouOrderRow): number | null {
  return order.requested_pick_up_store_id ?? order.store_id;
}

async function fetchOrder(
  supabase: ServiceClient,
  orderId: number,
): Promise<{ order: ThankYouOrderRow; table: OrderTable } | null> {
  for (const table of ["orders", "archived_orders"] as const) {
    const { data, error } = await supabase
      .from(table)
      .select(ORDER_COLUMNS)
      .eq("id", orderId)
      .maybeSingle();

    if (error) {
      throw new Error(`Failed to load order #${orderId} from ${table}: ${error.message}`);
    }
    if (data) return { order: data as ThankYouOrderRow, table };
  }
  return null;
}

async function fetchSettingsByKeys(
  supabase: ServiceClient,
  keys: string[],
): Promise<Record<string, string>> {
  const { data, error } = await supabase
    .from("settings")
    .select("key, value")
    .in("key", keys);

  if (error) {
    throw new Error(`Failed to load settings: ${error.message}`);
  }

  return (data ?? []).reduce<Record<string, string>>((acc, row) => {
    acc[row.key] = row.value;
    return acc;
  }, {});
}

async function fetchStoreName(
  supabase: ServiceClient,
  storeId: number,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("store_locations")
    .select("name")
    .eq("id", storeId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to load store #${storeId}: ${error.message}`);
  }
  return (data as { name: string } | null)?.name ?? null;
}

export async function sendOrderThankYouEmail(
  orderId: number,
  options: { resend?: boolean } = {},
): Promise<OrderThankYouEmailResult> {
  const supabase = createServiceClient();
  const found = await fetchOrder(supabase, orderId);

  if (!found) {
    throw new ThankYouEmailError(`Order #${orderId} not found.`, 404);
  }

  const { order, table } = found;

  if (order.status === "cancelled") {
    throw new ThankYouEmailError(
      `Order #${orderId} is cancelled, so no thank-you email was sent.`,
      400,
    );
  }

  if (order.thank_you_email_sent_at && !options.resend) {
    return { status: "already_sent", orderId, sentAt: order.thank_you_email_sent_at };
  }

  const recipient = order.customer_email?.trim() ?? "";
  if (!recipient || !isValidEmail(recipient)) {
    throw new ThankYouEmailError(
      `Order #${orderId} has no valid customer email address.`,
      400,
    );
  }

  const storeId = resolveOrderStoreId(order);
  const [settings, storeName] = await Promise.all([
    fetchSettingsByKeys(supabase, [GOOGLE_REVIEW_LINKS_KEY, CONTACT_PHONE_SETTING]),
    storeId != null ? fetchStoreName(supabase, storeId) : Promise.resolve(null),
  ]);

  const reviewUrl = resolveGoogleReviewUrl(
    parseGoogleReviewLinks(settings[GOOGLE_REVIEW_LINKS_KEY]),
    storeId,
  );
  if (!reviewUrl) {
    throw new ThankYouEmailError(
      "No Google review link is set. Add one in Settings → Google review links.",
      400,
    );
  }

  const displayStoreName = publicStoreName(storeName);
  const templateVariables: Record<string, string> = {
    customerName: firstName(order.customer_name),
    orderId: `SE-${order.id}`,
    storeName: displayStoreName,
    reviewUrl,
    contact_phone: settings[CONTACT_PHONE_SETTING]?.trim() ?? "",
    siteUrl: getSiteOrigin(),
  };

  await sendEmail({
    senderEmail: DEFAULT_SENDER_EMAIL,
    senderName: DEFAULT_SENDER_NAME,
    recipientEmails: [recipient],
    templateId: ORDER_THANK_YOU_TEMPLATE,
    templateVarialbles: templateVariables,
  });

  const sentAt = new Date().toISOString();
  const { error: updateError } = await supabase
    .from(table)
    .update({ thank_you_email_sent_at: sentAt })
    .eq("id", orderId);

  if (updateError) {
    // The email went out; only the record of it failed. Say so rather than hide it.
    throw new Error(
      `Thank-you email sent to ${recipient}, but saving that on order #${orderId} failed: ${updateError.message}`,
    );
  }

  console.log(
    `[order-thank-you] Sent ${ORDER_THANK_YOU_TEMPLATE} for order #${orderId} (${table}) to ${recipient}`,
  );

  return {
    status: "sent",
    orderId,
    sentAt,
    recipient,
    reviewUrl,
    storeName: displayStoreName,
  };
}
