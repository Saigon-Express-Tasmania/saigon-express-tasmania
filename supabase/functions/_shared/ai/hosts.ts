/**
 * Pictures the AI functions may fetch or hand to a model: only our own site and CDN, plus the
 * hosts in the AI_IMAGE_REFERENCE_HOSTS secret (comma-separated). Nothing else may be fetched.
 */
export function isAllowedImageHost(hostname: string): boolean {
  const extra = (Deno.env.get("AI_IMAGE_REFERENCE_HOSTS") ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter(Boolean);
  const host = hostname.toLowerCase();
  return host === "saigonexpress.com.au" || host.endsWith(".saigonexpress.com.au") || extra.includes(host);
}

export function isAllowedImageUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && isAllowedImageHost(parsed.hostname);
  } catch {
    return false;
  }
}
