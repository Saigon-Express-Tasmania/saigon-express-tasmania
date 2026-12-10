function dimensionsWithinMax(
  width: number,
  height: number,
  maxSize: number,
): { width: number; height: number } {
  if (width <= maxSize && height <= maxSize) {
    return { width, height };
  }
  const scale = Math.min(maxSize / width, maxSize / height);
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

function outputNameForSize(originalName: string, size: number, ext: string): string {
  const base = originalName.replace(/\.[^.]+$/, '') || 'image';
  return `${base}_${size}.${ext}`;
}

function outputMimeType(sourceType: string): { mime: string; ext: string } {
  if (sourceType === 'image/png') {
    return { mime: 'image/png', ext: 'png' };
  }
  if (sourceType === 'image/webp') {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return { mime: 'image/jpeg', ext: 'jpg' };
}

/** Downscale so width and height are each <= maxSize (no upscaling). */
export async function resizeImageFile(file: File, maxSize: number): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    const { width, height } = dimensionsWithinMax(
      bitmap.width,
      bitmap.height,
      maxSize,
    );
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not get canvas context.');
    ctx.drawImage(bitmap, 0, 0, width, height);

    const { mime, ext } = outputMimeType(file.type);
    const quality = mime === 'image/jpeg' ? 0.88 : undefined;
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) =>
          result
            ? resolve(result)
            : reject(new Error('Failed to encode resized image.')),
        mime,
        quality,
      );
    });

    return new File([blob], outputNameForSize(file.name, maxSize, ext), {
      type: mime,
    });
  } finally {
    bitmap.close();
  }
}

export async function resizeImageToSizes(
  file: File,
  sizes: number[],
): Promise<File[]> {
  const uniqueSizes = [...new Set(sizes)].filter((s) => s > 0).sort((a, b) => a - b);
  return Promise.all(uniqueSizes.map((size) => resizeImageFile(file, size)));
}

/**
 * Re-encodes an image as WebP at most `maxWidth` wide (never wider than it was), on a white
 * background so transparent packshots don't turn black. Used for stock photos in blog posts, the
 * same way the command-line generator stores them (sharp, WebP, 1600 px).
 */
export async function toWebp(
  blob: Blob,
  fileName: string,
  maxWidth = 1600,
  quality = 0.82,
): Promise<{ file: File; width: number; height: number }> {
  const bitmap = await createImageBitmap(blob);
  try {
    const scale = Math.min(1, maxWidth / bitmap.width);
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
    const webp = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => (result ? resolve(result) : reject(new Error('Failed to encode the photo as WebP.'))),
        'image/webp',
        quality,
      );
    });
    if (webp.type !== 'image/webp') throw new Error('This browser cannot encode WebP images.');
    const name = `${fileName.replace(/\.[^.]+$/, '') || 'photo'}.webp`;
    return { file: new File([webp], name, { type: 'image/webp' }), width, height };
  } finally {
    bitmap.close();
  }
}
