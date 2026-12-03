// Builds the 1200x630 social share images in public/og from the page heroes.
// Run: node scripts/build-og-images.mjs
import { mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const sourceDir = path.join(root, "public", "manus-storage");
const outDir = path.join(root, "public", "og");

/** Output name (matches OG_IMAGES in src/lib/seo-metadata.ts) → source hero. */
const IMAGES = {
  home: "saigo_express__hero_Native_5d9afb69.jpg",
  menu: "menu__hero.webp",
  catering: "catering-hero-counter_71eb7271.jpg",
  wholesale: "wholesale__hero.jpg",
  franchise: "franchise__hero.webp",
};

await mkdir(outDir, { recursive: true });

for (const [name, source] of Object.entries(IMAGES)) {
  const target = path.join(outDir, `${name}.jpg`);
  const info = await sharp(path.join(sourceDir, source))
    .resize(1200, 630, { fit: "cover", position: "attention" })
    .jpeg({ quality: 82, mozjpeg: true })
    .toFile(target);
  console.log(`${name}.jpg  ${info.width}x${info.height}  ${Math.round(info.size / 1024)} KB`);
}
