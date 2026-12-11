/** A route segment decoded once; the raw segment when it is not valid percent-encoding. */
export function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}
