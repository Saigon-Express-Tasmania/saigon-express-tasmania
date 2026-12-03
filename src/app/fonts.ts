import { DM_Sans, Noto_Sans, Noto_Serif } from "next/font/google";

/*
 * All three are variable fonts: leaving out `weight` downloads one file per
 * style and subset that covers every weight, instead of one file per weight.
 */

/** Primary UI sans — self-hosted via next/font (avoids render-blocking CSS @import). */
export const dmSans = DM_Sans({
  subsets: ["latin", "latin-ext"],
  style: ["normal", "italic"],
  variable: "--font-dm-sans",
  display: "swap",
});

/** Serif headings — full Vietnamese coverage (Playfair/DM Serif lack vi glyphs). */
export const notoSerif = Noto_Serif({
  subsets: ["latin", "vietnamese"],
  style: ["normal", "italic"],
  variable: "--font-serif",
  display: "swap",
});

/**
 * Sans fallback for Vietnamese body/UI when DM Sans has no glyph. Not
 * preloaded: it is only fetched when a page actually needs those glyphs.
 */
export const notoSans = Noto_Sans({
  subsets: ["latin", "vietnamese"],
  variable: "--font-sans-fallback",
  display: "swap",
  preload: false,
});
