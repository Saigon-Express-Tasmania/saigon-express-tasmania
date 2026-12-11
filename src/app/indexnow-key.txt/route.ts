import { indexNowKey } from "@/lib/indexnow";

/**
 * https://saigonexpress.com.au/indexnow-key.txt — the IndexNow key, which the
 * engines fetch to check that a submission came from this site (`keyLocation`
 * in src/lib/indexnow.ts). 404 when `INDEXNOW_KEY` is not set. Netlify applies a
 * new environment variable on the next deploy. The locale proxy skips paths with a dot.
 */
export const dynamic = "force-dynamic";

export function GET() {
  const key = indexNowKey();
  if (!key) return new Response("Not found", { status: 404 });
  return new Response(key, {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });
}
