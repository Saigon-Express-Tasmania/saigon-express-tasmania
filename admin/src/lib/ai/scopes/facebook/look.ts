/**
 * What a picture looks like, small enough to store: a 16x16 grey thumbnail that survives resizing
 * and re-compression. A port of fbposter/src/fbposter/core/images.py (Look, look_at), stored the
 * same way (base64 of the 256 grey bytes), so a look made here matches one made by fbposter.
 *
 * Pure module with no `@/` imports, so tests can load it directly.
 */

// Two images are the same picture when no cell of their thumbnails differs by more than this (out
// of 255). Measured on the 343 seed posters: a re-compressed, smaller copy differed by 7 at most,
// and two different designs by 19 at least.
export const SAME_PICTURE = 10;
export const CELLS = 16;
const SAME_SHAPE = 0.03;

export type Look = { thumbnail: string; width: number; height: number };

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

/** Pillow's RGB → L conversion. */
export function greyOf(red: number, green: number, blue: number): number {
  return (red * 19595 + green * 38470 + blue * 7471 + 0x8000) >> 16;
}

/**
 * For each output cell, the source pixels whose centres fall in it (Pillow's BOX filter: a pixel j
 * belongs to cell c when c * scale < j + 0.5 <= (c + 1) * scale).
 */
function boxBounds(size: number, cells: number): Array<[number, number]> {
  const scale = size / cells;
  return Array.from({ length: cells }, (_, cell) => {
    let start = Math.floor(cell * scale - 0.5) + 1;
    let end = Math.floor((cell + 1) * scale - 0.5) + 1;
    start = Math.max(0, Math.min(size - 1, start));
    end = Math.max(start + 1, Math.min(size, end));
    return [start, end];
  });
}

/** The look of a grey image, rows top to bottom. */
export function lookFromGrey(grey: ArrayLike<number>, width: number, height: number): Look {
  if (width < 1 || height < 1 || grey.length < width * height) throw new Error('Not an image.');
  const columns = boxBounds(width, CELLS);
  const rows = boxBounds(height, CELLS);
  // Across first, then down, rounding in between, as Pillow does.
  const across = new Float64Array(height * CELLS);
  for (let y = 0; y < height; y++) {
    for (let cell = 0; cell < CELLS; cell++) {
      const [start, end] = columns[cell];
      let sum = 0;
      for (let x = start; x < end; x++) sum += grey[y * width + x];
      across[y * CELLS + cell] = Math.round(sum / (end - start));
    }
  }
  const cells = new Uint8Array(CELLS * CELLS);
  for (let row = 0; row < CELLS; row++) {
    const [start, end] = rows[row];
    for (let cell = 0; cell < CELLS; cell++) {
      let sum = 0;
      for (let y = start; y < end; y++) sum += across[y * CELLS + cell];
      cells[row * CELLS + cell] = Math.min(255, Math.max(0, Math.round(sum / (end - start))));
    }
  }
  return { thumbnail: toBase64(cells), width, height };
}

/** The look of RGBA pixels (canvas ImageData), drawn on white where they were see-through. */
export function lookFromRgba(data: ArrayLike<number>, width: number, height: number): Look {
  const grey = new Uint8Array(width * height);
  for (let index = 0; index < width * height; index++) {
    const alpha = data[index * 4 + 3] / 255;
    const on = (value: number) => Math.round(value * alpha + 255 * (1 - alpha));
    grey[index] = greyOf(on(data[index * 4]), on(data[index * 4 + 1]), on(data[index * 4 + 2]));
  }
  return lookFromGrey(grey, width, height);
}

export function isLook(value: unknown): value is Look {
  if (!value || typeof value !== 'object') return false;
  const look = value as Record<string, unknown>;
  return typeof look.thumbnail === 'string' && Number(look.width) > 0 && Number(look.height) > 0;
}

/** Whether two looks are the same picture, at any size. */
export function sameLook(one: Look, two: Look): boolean {
  if (Math.abs((one.width * two.height) / (one.height * two.width) - 1) > SAME_SHAPE) return false;
  const a = fromBase64(one.thumbnail);
  const b = fromBase64(two.thumbnail);
  if (a.length !== b.length) return false;
  return a.every((value, index) => Math.abs(value - b[index]) <= SAME_PICTURE);
}
