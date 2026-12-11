import supabase from '@/lib/supabase/client';

/** Response of the order-thank-you-email Edge Function. */
export type OrderThankYouEmailResponse =
  | { status: 'already_sent'; orderId: number; sentAt: string }
  | {
      status: 'sent';
      orderId: number;
      sentAt: string;
      recipient: string;
      reviewUrl: string;
      storeName: string;
    };

/**
 * Emails the order's customer the thank-you message with the Google review link
 * (live or archived order). Without `resend`, an order that already had it is left
 * alone and `{ status: 'already_sent' }` comes back.
 */
export async function invokeOrderThankYouEmail(
  orderId: number,
  options: { resend?: boolean } = {},
): Promise<OrderThankYouEmailResponse> {
  const {
    data: { session },
  } = await supabase.auth.getSession();

  if (!session?.access_token) {
    throw new Error('You must be signed in to send email.');
  }

  const { data, error } = await supabase.functions.invoke('order-thank-you-email', {
    body: { orderId, resend: options.resend === true },
    headers: {
      Authorization: `Bearer ${session.access_token}`,
    },
  });

  if (error) {
    // Non-2xx answers carry the function's { error } message in the response body.
    const context = (error as { context?: unknown }).context;
    if (context instanceof Response) {
      const body = (await context.json().catch(() => null)) as { error?: string } | null;
      if (body?.error) throw new Error(body.error);
    }
    throw new Error(error.message || 'Failed to send the thank-you email.');
  }

  const response = data as (OrderThankYouEmailResponse & { error?: string }) | null;
  if (!response) {
    throw new Error('The thank-you email function returned nothing.');
  }
  if (response.error) {
    throw new Error(response.error);
  }
  return response;
}
