/**
 * A streamed NDJSON response for long provider calls: one JSON object per line, with a ping every
 * 15 s so idle connections (and proxies) stay open while the model works.
 */
import { corsHeaders } from "../cors.ts";

const PING_MS = 15_000;

export type SendEvent = (event: unknown) => void;

export function ndjsonResponse(
  run: (send: SendEvent) => Promise<void>,
  onCancel?: () => void,
): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      let open = true;
      const send: SendEvent = (event) => {
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        } catch {
          open = false;
        }
      };
      const ping = setInterval(() => send({ type: "ping" }), PING_MS);
      try {
        await run(send);
      } finally {
        clearInterval(ping);
        open = false;
        try {
          controller.close();
        } catch {
          // Already closed by the client.
        }
      }
    },
    cancel() {
      onCancel?.();
    },
  });

  return new Response(body, {
    headers: {
      ...corsHeaders,
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    },
  });
}
