/**
 * Turns an AI-drawn draft into a product's images, the same way the product pages do: the
 * same sizes, the same R2 folders and file names, and the same image_urls JSON.
 */
import { resizeImageToSizes } from '@/lib/image-resize';
import { downloadR2Object } from '@/lib/r2-client';
import {
  parseMenuImageUrls,
  previewFromParsedMenuImages,
  serializeMenuImageUrls,
} from '@/lib/menu-image-urls';
import type { ImageUrlsMap } from '@/lib/image-urls';
import type { ImageDraft, ToolContext } from './types';

/** Sizes and folders per product type (Menu.tsx, CateringPacks.tsx, WholesaleProducts.tsx). */
export const PRODUCT_IMAGE_TARGETS = {
  alacarte: { folder: 'products/menu', sizes: [256, 512, 1024, 1920] },
  catering: { folder: 'products/catering-packs', sizes: [256, 512, 1024, 1920] },
  wholesale: { folder: 'products/wholesale-products', sizes: [256, 512, 1024, 1448] },
} as const;

export const AI_DRAFT_FOLDER = 'ai-assistant/drafts';

/** Drafts drawn in this browser session, so applying one does not download it again. */
const draftCache = new Map<string, Blob>();

export function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: mimeType });
}

/** Re-encodes any image as a full-size JPEG (Gemini usually sends PNG, which is far larger). */
export async function toJpegFile(blob: Blob, name: string): Promise<File> {
  const bitmap = await createImageBitmap(blob);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get canvas context.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    const jpeg = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('Failed to encode the image.'))),
        'image/jpeg',
        0.92,
      );
    });
    return new File([jpeg], name, { type: 'image/jpeg' });
  } finally {
    bitmap.close();
  }
}

/** Stores a drawn image in R2 so the proposal, the log and a later apply can all find it. */
export async function uploadDraftImage(
  context: Pick<ToolContext, 'uploadMedia' | 'conversationId'>,
  image: { base64: string; mimeType: string },
  slug: string,
): Promise<{ url: string; path: string; file: File }> {
  const file = await toJpegFile(base64ToBlob(image.base64, image.mimeType), `${slug}.jpg`);
  const { publicUrl, path } = await context.uploadMedia(file, {
    folder: AI_DRAFT_FOLDER,
    fileName: `${context.conversationId}-${slug}-${Date.now()}.jpg`,
  });
  draftCache.set(publicUrl, file);
  return { url: publicUrl, path, file };
}

export async function blobToBase64(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** A small JPEG of an image as base64, so the model can look at what was drawn cheaply. */
export async function smallJpegBase64(file: File, size = 512): Promise<string> {
  const [small] = await resizeImageToSizes(file, [size]);
  return blobToBase64(small);
}

/**
 * Any image as a JPEG at most `size` px on its longest side, base64, on white (so transparent
 * images don't turn black). For showing the model a photo it could not be given as a link.
 */
export async function previewJpegBase64(blob: Blob, size = 512): Promise<string> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, size / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get canvas context.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);
    const jpeg = await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((out) => (out ? resolve(out) : reject(new Error('Could not encode the preview.'))), 'image/jpeg', 0.72),
    );
    return blobToBase64(jpeg);
  } finally {
    bitmap.close();
  }
}

/** Whether the browser can load an image URL (an <img> load ignores CORS). */
export function canLoadImage(url: string, timeoutMs = 8000): Promise<boolean> {
  return new Promise((resolve) => {
    const img = new Image();
    const timer = window.setTimeout(() => {
      img.src = '';
      resolve(false);
    }, timeoutMs);
    img.onload = () => {
      window.clearTimeout(timer);
      resolve(img.naturalWidth > 0);
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      resolve(false);
    };
    img.src = url;
  });
}

async function loadDraft(draft: ImageDraft): Promise<Blob> {
  const cached = draftCache.get(draft.draftUrl);
  if (cached) return cached;
  // The S3 API (already used by the admin for uploads) works where the CDN may not allow CORS.
  const stored = draft.draftPath ? await downloadR2Object(draft.draftPath) : null;
  if (stored) return stored;
  const response = await fetch(draft.draftUrl);
  if (!response.ok) throw new Error(`Could not download the drafted image (HTTP ${response.status}).`);
  return response.blob();
}

/**
 * Uploads every size of the draft into the product's folder and returns the columns to write.
 * Extra images ("more") already on the product are kept.
 */
export async function buildProductImagePatch(
  draft: ImageDraft,
  currentImageUrls: unknown,
  uploadMedia: ToolContext['uploadMedia'],
): Promise<Record<string, unknown>> {
  const source = await toJpegFile(await loadDraft(draft), `${draft.slug}.jpg`);

  const target = PRODUCT_IMAGE_TARGETS[draft.productType];
  const sizes = [...target.sizes].sort((a, b) => a - b);
  const files = await resizeImageToSizes(source, sizes);
  const timestamp = Date.now();

  const urls: ImageUrlsMap = {};
  for (let i = 0; i < sizes.length; i++) {
    const { publicUrl } = await uploadMedia(files[i], {
      folder: target.folder,
      fileName: `${draft.slug}-${timestamp}_${sizes[i]}.jpg`,
      upsert: true,
    });
    urls[String(sizes[i])] = publicUrl;
  }

  if (draft.productType === 'wholesale') {
    return { image_urls: urls };
  }

  const { more } = parseMenuImageUrls(currentImageUrls);
  const imageUrls = serializeMenuImageUrls(urls, more);
  if (draft.productType === 'catering') {
    // CateringPacks.tsx keeps image_url as the smallest size for older pages.
    return {
      image_urls: imageUrls,
      image_url: previewFromParsedMenuImages({ sizes: urls, more }, sizes) ?? null,
    };
  }
  return { image_urls: imageUrls };
}

/** The URL to show for a product's current photo, preferring a mid-size copy. */
export function productPreviewUrl(imageUrls: unknown, imageUrl?: string | null): string | null {
  const parsed = parseMenuImageUrls(imageUrls);
  return previewFromParsedMenuImages(parsed, [1024, 1448, 1920, 512, 256]) ?? imageUrl ?? null;
}
