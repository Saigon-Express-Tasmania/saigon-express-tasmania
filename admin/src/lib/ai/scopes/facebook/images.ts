/**
 * The post images, made in the browser with a canvas: our real logo in a corner (imagegen.py
 * add_logo), real menu photos with a red headline band (layout.py compose), a JPEG under 4 MB
 * marked as AI-made when it is (final_jpeg), and its look and sha256. Keep in step with fbposter.
 *
 * Images go straight to R2 as facebook/posts/<uuid>.jpg. Not through uploadMedia, whose JPEG
 * re-optimising would drop the AI label.
 */
import { downloadR2Object, getR2PublicUrl, uploadR2Object } from '@/lib/r2-client';
import { ENV } from '@/constants/env';
import fontUrl from '../../../../../../fbposter/brand/fonts/BeVietnamPro-Bold.ttf';
import logoUrl from '../../../../../../fbposter/brand/logo.png';
import type { Corner, Shape } from './checks';
import { type Look, lookFromRgba } from './look';
import { withAiLabel } from './xmp';

export const SIZES: Record<Shape, [number, number]> = { square: [1080, 1080], portrait: [1080, 1350] };
export const ASPECT: Record<Shape, string> = { square: '1:1', portrait: '4:5' };
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
export const POST_FOLDER = 'facebook/posts';

// Our colours, from the brief.
const RED = 'rgb(200, 16, 46)';
const GOLD = 'rgb(232, 160, 32)';
const WARM_WHITE = 'rgb(250, 248, 244)';
// A photo is cut to the shape when that loses at most this much of it. Otherwise it is shown
// whole, on warm white.
const MAX_CUT = 0.22;
const BAND_SHARE = 0.2;
const MARGIN = 0.06;
const LOGO_WIDTH = 0.24;
const LOGO_MARGIN = 0.035;
const LOGO_SHADOW = 120;
const LOGO_SHADOW_OFFSET = 0.012;
const LOGO_SHADOW_BLUR = 0.025;
const FONT_FAMILY = 'Be Vietnam Pro (posts)';

export type PostImage = {
  url: string;
  path: string;
  sha256: string;
  look: Look;
  width: number;
  height: number;
  made_by_ai: boolean;
};

type Drawable = ImageBitmap | HTMLCanvasElement;

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot draw images.');
  context.imageSmoothingQuality = 'high';
  return [canvas, context];
}

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Blob([bytes], { type: mimeType });
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

/** The R2 key of an address on our CDN, or null. */
export function r2PathOf(url: string): string | null {
  const base = (ENV.r2PublicUrl ?? '').replace(/\/+$/, '');
  if (!base || !url.startsWith(`${base}/`)) return null;
  return decodeURIComponent(url.slice(base.length + 1).split(/[?#]/)[0]);
}

/** A picture from our CDN or anywhere that allows it. The S3 API works where the CDN has no CORS. */
export async function downloadPicture(url: string, path?: string | null): Promise<Blob> {
  const key = path || r2PathOf(url);
  if (key) {
    const stored = await downloadR2Object(key);
    if (stored) return stored;
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not download ${url} (HTTP ${response.status}).`);
  return response.blob();
}

/** The picture the right way up, on white where it is see-through. */
export async function openPicture(blob: Blob): Promise<ImageBitmap> {
  return createImageBitmap(blob, { imageOrientation: 'from-image' });
}

let logoPromise: Promise<ImageBitmap> | null = null;
function logo(): Promise<ImageBitmap> {
  logoPromise ??= fetch(logoUrl)
    .then((response) => response.blob())
    .then((blob) => createImageBitmap(blob));
  return logoPromise;
}

let fontPromise: Promise<boolean> | null = null;
/** Our typeface. False when it could not be loaded: a bold system font is used instead. */
export function loadFont(): Promise<boolean> {
  fontPromise ??= (async () => {
    try {
      const face = new FontFace(FONT_FAMILY, `url(${fontUrl})`, { weight: '700' });
      await face.load();
      document.fonts.add(face);
      return true;
    } catch {
      return false;
    }
  })();
  return fontPromise;
}

/** Our real logo in a corner, with a soft shadow in its own shape. Drawn logos come out misspelled. */
export async function addLogo(context: CanvasRenderingContext2D, width: number, height: number, corner: Corner) {
  const mark = await logo();
  const logoWidth = Math.round(width * LOGO_WIDTH);
  const logoHeight = Math.round((mark.height * logoWidth) / mark.width);
  const margin = Math.round(width * LOGO_MARGIN);
  const left = corner.includes('left') ? margin : width - logoWidth - margin;
  const top = corner.includes('top') ? margin : height - logoHeight - margin;

  const [shade, shadeContext] = canvasOf(logoWidth, logoHeight);
  shadeContext.drawImage(mark, 0, 0, logoWidth, logoHeight);
  shadeContext.globalCompositeOperation = 'source-in';
  shadeContext.fillStyle = '#000';
  shadeContext.fillRect(0, 0, logoWidth, logoHeight);

  const offset = Math.max(1, Math.round(logoWidth * LOGO_SHADOW_OFFSET));
  context.save();
  context.filter = `blur(${Math.max(1, Math.round(logoWidth * LOGO_SHADOW_BLUR))}px)`;
  context.globalAlpha = LOGO_SHADOW / 255;
  context.drawImage(shade, left + offset, top + offset);
  context.restore();
  context.drawImage(mark, left, top, logoWidth, logoHeight);
}

/** A drawn image with our logo on it, at the size it came in. */
export async function withLogo(picture: Drawable, corner: Corner): Promise<HTMLCanvasElement> {
  const [canvas, context] = canvasOf(picture.width, picture.height);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0);
  await addLogo(context, canvas.width, canvas.height, corner);
  return canvas;
}

/** Cut to the size when little is lost, else the whole photo on warm white. */
function fit(context: CanvasRenderingContext2D, photo: Drawable, x: number, y: number, width: number, height: number) {
  const ratio = photo.width / photo.height;
  const target = width / height;
  const kept = Math.min(ratio, target) / Math.max(ratio, target);
  if (1 - kept <= MAX_CUT) {
    const scale = Math.max(width / photo.width, height / photo.height);
    const sourceWidth = width / scale;
    const sourceHeight = height / scale;
    context.drawImage(
      photo,
      (photo.width - sourceWidth) / 2,
      (photo.height - sourceHeight) / 2,
      sourceWidth,
      sourceHeight,
      x,
      y,
      width,
      height,
    );
    return;
  }
  const scale = Math.min(width / photo.width, height / photo.height);
  const drawnWidth = Math.round(photo.width * scale);
  const drawnHeight = Math.round(photo.height * scale);
  context.drawImage(photo, x + Math.floor((width - drawnWidth) / 2), y + Math.floor((height - drawnHeight) / 2), drawnWidth, drawnHeight);
}

function fontOf(size: number, ours: boolean): string {
  return `700 ${size}px ${ours ? `"${FONT_FAMILY}"` : '"Segoe UI", Arial, sans-serif'}`;
}

/** The largest size up to `size` at which the text fits the room. */
function fitFont(context: CanvasRenderingContext2D, size: number, text: string, room: number, ours: boolean): number {
  for (;;) {
    context.font = fontOf(size, ours);
    const length = context.measureText(text).width;
    if (length <= room || size <= 18) return size;
    size = Math.max(18, Math.floor(size * Math.min(0.95, room / length)));
  }
}

function band(context: CanvasRenderingContext2D, top: number, width: number, height: number, lines: string[], ours: boolean) {
  context.fillStyle = RED;
  context.fillRect(0, top, width, height);
  const room = width * (1 - 2 * MARGIN);
  // The headline is large and white; a second line is smaller and gold.
  const shares = lines.length > 1 ? [0.42, 0.24] : [0.5];
  const sizes = lines.map((line, index) => fitFont(context, Math.round(height * shares[index]), line, room, ours));
  const metrics = lines.map((line, index) => {
    context.font = fontOf(sizes[index], ours);
    const measured = context.measureText(line);
    return { ascent: measured.fontBoundingBoxAscent, descent: measured.fontBoundingBoxDescent };
  });
  const heights = metrics.map((metric) => metric.ascent + metric.descent);
  const gap = Math.round(height * 0.06);
  let y = top + (height - heights.reduce((total, value) => total + value, 0) - gap * (lines.length - 1)) / 2;
  lines.forEach((line, index) => {
    context.font = fontOf(sizes[index], ours);
    context.fillStyle = index === 0 ? WARM_WHITE : GOLD;
    context.textAlign = 'center';
    context.textBaseline = 'alphabetic';
    context.fillText(line, width / 2, y + metrics[index].ascent);
    y += heights[index] + gap;
  });
}

/** One finished post image from a real photo. With words, a red band holds them, away from the logo's side. */
export async function composePhoto(photo: Drawable, shape: Shape, words: string[], corner: Corner): Promise<HTMLCanvasElement> {
  const [width, height] = SIZES[shape];
  const lines = words.map((line) => line.split(/\s+/).filter(Boolean).join(' ')).filter(Boolean).slice(0, 2);
  const bandAtTop = corner.includes('bottom');
  const bandHeight = lines.length ? Math.round(height * BAND_SHARE) : 0;
  const [canvas, context] = canvasOf(width, height);
  context.fillStyle = WARM_WHITE;
  context.fillRect(0, 0, width, height);
  fit(context, photo, 0, bandAtTop ? bandHeight : 0, width, height - bandHeight);
  if (lines.length) band(context, bandAtTop ? 0 : height - bandHeight, width, bandHeight, lines, await loadFont());
  await addLogo(context, width, height, corner);
  return canvas;
}

async function toJpeg(canvas: HTMLCanvasElement, quality: number): Promise<Uint8Array> {
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('Could not encode the image.'))), 'image/jpeg', quality),
  );
  return new Uint8Array(await blob.arrayBuffer());
}

/** Small enough for Facebook, and marked as made by AI when it was. Real photos are not. */
export async function finalJpeg(canvas: HTMLCanvasElement, madeByAi: boolean): Promise<Uint8Array> {
  for (const quality of [0.93, 0.88, 0.8, 0.7, 0.55]) {
    let bytes = await toJpeg(canvas, quality);
    if (madeByAi) bytes = withAiLabel(bytes);
    if (bytes.length <= MAX_IMAGE_BYTES) return bytes;
  }
  throw new Error('The image is too large for Facebook.');
}

export function lookOf(canvas: HTMLCanvasElement): Look {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('This browser cannot read images.');
  return lookFromRgba(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

export async function lookOfBitmap(picture: ImageBitmap): Promise<Look> {
  const [canvas, context] = canvasOf(picture.width, picture.height);
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0);
  return lookOf(canvas);
}

export async function sha256Hex(bytes: Uint8Array | ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Uploads a finished image and returns what fb_posts.images keeps of it. */
export async function uploadPostImage(canvas: HTMLCanvasElement, madeByAi: boolean): Promise<PostImage> {
  const bytes = await finalJpeg(canvas, madeByAi);
  const path = `${POST_FOLDER}/${crypto.randomUUID()}.jpg`;
  await uploadR2Object(path, bytes, 'image/jpeg');
  return {
    url: getR2PublicUrl(path),
    path,
    sha256: await sha256Hex(bytes),
    look: lookOf(canvas),
    width: canvas.width,
    height: canvas.height,
    made_by_ai: madeByAi,
  };
}

/** A small JPEG of a canvas as base64, so the model can look at it cheaply. */
export async function previewBase64(canvas: HTMLCanvasElement, longest = 384): Promise<string> {
  const scale = Math.min(1, longest / Math.max(canvas.width, canvas.height));
  const [small, context] = canvasOf(Math.round(canvas.width * scale), Math.round(canvas.height * scale));
  context.drawImage(canvas, 0, 0, small.width, small.height);
  return bytesToBase64(await toJpeg(small, 0.8));
}

/** Shrinks a picture so its longest side is at most `longest`, as a JPEG. */
export async function shrinkToJpeg(picture: ImageBitmap, longest: number, quality = 0.85): Promise<{ bytes: Uint8Array; width: number; height: number; canvas: HTMLCanvasElement }> {
  const scale = Math.min(1, longest / Math.max(picture.width, picture.height));
  const [canvas, context] = canvasOf(Math.round(picture.width * scale), Math.round(picture.height * scale));
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(picture, 0, 0, canvas.width, canvas.height);
  return { bytes: await toJpeg(canvas, quality), width: canvas.width, height: canvas.height, canvas };
}
