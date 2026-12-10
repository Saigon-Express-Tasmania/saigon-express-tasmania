import { invokeOrderThankYouEmail } from '@/lib/order-thank-you-api';
import { toast } from 'sonner';
import { formatTargetDateDisplay } from './salesOrderDb';
import type { SalesOrderRow } from './salesOrderShared';

export type ThankYouEmailOrder = Pick<
  SalesOrderRow,
  'id' | 'status' | 'customer_email' | 'thank_you_email_sent_at'
>;

/** Loose check, only to decide whether offering the email makes sense. */
export function hasCustomerEmail(email: string | null | undefined): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email?.trim() ?? '');
}

/** Why the email can't be sent for this order, or null when it can. */
export function thankYouEmailBlockedReason(order: ThankYouEmailOrder): string | null {
  if (order.status === 'cancelled') return 'Cancelled orders are not sent a thank-you email.';
  if (!hasCustomerEmail(order.customer_email)) return 'This order has no customer email address.';
  return null;
}

/**
 * Sends the order's thank-you email and reports the outcome in a toast.
 * Returns when the email was (last) sent, or null when it could not be sent.
 */
export async function sendThankYouEmailWithToast(
  orderId: number,
  resend: boolean,
): Promise<string | null> {
  try {
    const result = await invokeOrderThankYouEmail(orderId, { resend });
    if (result.status === 'already_sent') {
      toast.info(
        `A thank-you email was already sent for order #${orderId} on ${formatTargetDateDisplay(result.sentAt)}.`,
      );
    } else {
      toast.success(`Thank-you email sent to ${result.recipient}.`);
    }
    return result.sentAt;
  } catch (err) {
    toast.error(
      `Thank-you email not sent: ${err instanceof Error ? err.message : 'unknown error'}`,
    );
    return null;
  }
}
