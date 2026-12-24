import { DM_Sans, Fraunces } from "next/font/google";
import localFont from "next/font/local";

/*
 * All of these are variable fonts: leaving out `weight` downloads one file per
 * style and subset that covers every weight, instead of one file per weight.
 *
 * `subsets` only chooses which files are preloaded in `<head>`; the CSS still
 * declares every subset (latin-ext, vietnamese) and the browser fetches those
 * when a page uses their characters. Preloading is kept to the three files
 * that paint the top of an English page (body text, headings and the italic
 * heading accent), because every preload competes with the hero image.
 */

/** Primary UI sans — self-hosted via next/font (avoids render-blocking CSS @import). */
export const dmSans = DM_Sans({
  subsets: ["latin"],
  style: ["normal"],
  variable: "--font-dm-sans",
  display: "swap",
});

/**
 * Italic body text is rare and never at the top of a page. Declaring it in
 * its own call registers the same "DM Sans" family without preloading it.
 */
export const dmSansItalic = DM_Sans({
  subsets: ["latin"],
  style: ["italic"],
  display: "swap",
  preload: false,
});

/**
 * Display serif for headings. Fraunces has full Vietnamese coverage
 * (Playfair/DM Serif lack vi glyphs) and a warm, soft italic.
 */
export const displaySerif = Fraunces({
  subsets: ["latin"],
  style: ["normal", "italic"],
  variable: "--font-serif",
  display: "swap",
});

/**
 * Sans fallback for the Vietnamese letters DM Sans has no glyph for. Not
 * preloaded: it is only fetched when a page actually shows those letters.
 *
 * This is Noto Sans's own `vietnamese` subset file (14 KB, SIL Open Font
 * License, see fonts/NotoSans-OFL.txt), kept in the repository instead of
 * loaded through `next/font/google` because Google's CSS always declares every
 * subset: there "ơ", "ư", "ă" and "đ" match the 164 KB latin-ext file first,
 * and the joiner inside an emoji such as 👨‍🍳 pulled in the latin and
 * Devanagari files as well (about 300 KB for three characters on /catering).
 * The `unicode-range` below is that subset's own, so nothing else can match.
 */
export const notoSans = localFont({
  src: "./fonts/NotoSans-Vietnamese.woff2",
  weight: "100 900",
  style: "normal",
  variable: "--font-sans-fallback",
  display: "swap",
  preload: false,
  adjustFontFallback: false,
  declarations: [
    {
      prop: "unicode-range",
      value:
        "U+102-103, U+110-111, U+128-129, U+168-169, U+1A0-1A1, U+1AF-1B0, U+300-301, U+303-304, U+308-309, U+323, U+329, U+1EA0-1EF9, U+20AB",
    },
  ],
});
