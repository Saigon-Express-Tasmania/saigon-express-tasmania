/** Calls an Edge Function with the signed-in admin's session and returns its JSON. */
import { ENV } from '@/constants/env';
import supabase from '@/lib/supabase/client';

export class FunctionError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly data: Record<string, unknown> | null,
  ) {
    super(message);
  }
}

export async function callFunction<T>(name: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session?.access_token) throw new Error('You are signed out. Sign in again.');
  let response: Response;
  try {
    response = await fetch(`${ENV.supabaseUrl.replace(/\/$/, '')}/functions/v1/${name}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.access_token}`,
        apikey: ENV.supabasePublishableKey,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    // A function that is not deployed fails its CORS check, which the browser reports only as this.
    throw new FunctionError(`Could not reach the ${name} function. Has it been deployed?`, 0, null);
  }
  let data: Record<string, unknown> | null = null;
  try {
    data = (await response.json()) as Record<string, unknown>;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const message = typeof data?.error === 'string' ? data.error : `${name} returned HTTP ${response.status}.`;
    throw new FunctionError(message, response.status, data);
  }
  return data as T;
}
