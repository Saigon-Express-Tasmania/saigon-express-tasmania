import { requireAdmin } from "../_shared/auth.ts";
import { handleCors, jsonResponse } from "../_shared/cors.ts";
import {
  sendOrderThankYouEmail,
  ThankYouEmailError,
} from "../_shared/order-thank-you-email.ts";

/**
 * Admin only. Sends the customer of an order (live or archived) the thank-you email
 * with the Google review link, and records when it was sent.
 *
 * Body: { orderId: number, resend?: boolean }
 * Without resend, an order that already had the email is left alone
 * ({ status: "already_sent" }).
 */

type ThankYouRequest = { orderId: number; resend: boolean };

function parseRequest(body: unknown): ThankYouRequest {
  if (!body || typeof body !== "object") {
    throw new ThankYouEmailError("Invalid request body", 400);
  }

  const data = body as Record<string, unknown>;
  const orderId = Number(data.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) {
    throw new ThankYouEmailError("orderId must be a positive integer", 400);
  }

  if (data.resend != null && typeof data.resend !== "boolean") {
    throw new ThankYouEmailError("resend must be true or false", 400);
  }

  return { orderId, resend: data.resend === true };
}

Deno.serve(async (req) => {
  const cors = handleCors(req);
  if (cors) return cors;

  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  const auth = await requireAdmin(req);
  if (!auth.ok) return auth.response;

  try {
    const { orderId, resend } = parseRequest(await req.json());
    const result = await sendOrderThankYouEmail(orderId, { resend });
    return jsonResponse(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Failed to send thank-you email";
    const status = err instanceof ThankYouEmailError ? err.status : 500;
    console.error(`[order-thank-you-email] Error (admin ${auth.userId}):`, err);
    return jsonResponse({ error: message }, status);
  }
});
