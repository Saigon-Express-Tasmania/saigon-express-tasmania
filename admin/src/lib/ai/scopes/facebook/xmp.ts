/**
 * Marks a JPEG as made by AI: the IPTC digital source type "trainedAlgorithmicMedia", in an XMP
 * segment, which Facebook reads to show its "AI info" label. The same packet as fbposter's
 * imagegen.py AI_LABEL. Real photos are never marked.
 *
 * Pure module with no `@/` imports, so tests can load it directly.
 */

export const AI_SOURCE_TYPE = 'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia';

export const AI_LABEL =
  '<x:xmpmeta xmlns:x="adobe:ns:meta/">' +
  '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">' +
  '<rdf:Description rdf:about="" ' +
  'xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" ' +
  `Iptc4xmpExt:DigitalSourceType="${AI_SOURCE_TYPE}"/>` +
  '</rdf:RDF></x:xmpmeta>';

const XMP_HEADER = 'http://ns.adobe.com/xap/1.0/\0';
const encoder = new TextEncoder();

type Segment = { marker: number; start: number; end: number };

/** The marker segments before the image data (SOS), each with its byte range. */
export function jpegSegments(bytes: Uint8Array): Segment[] {
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Error('Not a JPEG.');
  const segments: Segment[] = [];
  let offset = 2;
  while (offset + 4 <= bytes.length) {
    if (bytes[offset] !== 0xff) throw new Error('The JPEG is damaged.');
    const marker = bytes[offset + 1];
    if (marker === 0xda) break;
    const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
    if (length < 2 || offset + 2 + length > bytes.length) throw new Error('The JPEG is damaged.');
    segments.push({ marker, start: offset, end: offset + 2 + length });
    offset += 2 + length;
  }
  return segments;
}

function isXmp(bytes: Uint8Array, segment: Segment): boolean {
  if (segment.marker !== 0xe1) return false;
  const header = encoder.encode(XMP_HEADER);
  const body = bytes.subarray(segment.start + 4, segment.start + 4 + header.length);
  return body.length === header.length && body.every((value, index) => value === header[index]);
}

/** The XMP packet of a JPEG, or null. */
export function readXmp(bytes: Uint8Array): string | null {
  for (const segment of jpegSegments(bytes)) {
    if (isXmp(bytes, segment)) {
      const start = segment.start + 4 + encoder.encode(XMP_HEADER).length;
      return new TextDecoder().decode(bytes.subarray(start, segment.end));
    }
  }
  return null;
}

/** The JPEG with the AI label as its only XMP, right after the JFIF/EXIF headers. */
export function withAiLabel(bytes: Uint8Array): Uint8Array {
  const segments = jpegSegments(bytes);
  const payload = encoder.encode(XMP_HEADER + AI_LABEL);
  const length = payload.length + 2;
  const segment = new Uint8Array(2 + length);
  segment.set([0xff, 0xe1, length >> 8, length & 0xff]);
  segment.set(payload, 4);

  // Kept: everything but an earlier XMP. The label goes after the leading APP0/APP1 segments.
  const kept = segments.filter((item) => !isXmp(bytes, item));
  let insertAt = 2;
  for (const item of kept) {
    if (item.marker !== 0xe0 && item.marker !== 0xe1) break;
    insertAt = item.end;
  }
  const dataStart = segments.length ? segments[segments.length - 1].end : 2;

  const parts: Uint8Array[] = [bytes.subarray(0, 2)];
  for (const item of kept) {
    if (item.end <= insertAt) parts.push(bytes.subarray(item.start, item.end));
  }
  parts.push(segment);
  for (const item of kept) {
    if (item.end > insertAt) parts.push(bytes.subarray(item.start, item.end));
  }
  parts.push(bytes.subarray(dataStart));

  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export function hasAiLabel(bytes: Uint8Array): boolean {
  return readXmp(bytes)?.includes(AI_SOURCE_TYPE) ?? false;
}
