"use client";

import { FONT_WAIT_SCRIPT } from "@/components/home/motion/font-wait";
import { MOTION_INIT_SCRIPT } from "@/components/home/motion/motion-preference";

/**
 * Sets `data-motion` on the page's root element while the HTML is still being
 * read, before the first paint, and lets the hero's text wait for its fonts.
 * Must be the root element's first child.
 *
 * It only has to run in the server's HTML. When the page is opened by a link
 * inside the site, React builds it in the browser (where scripts don't run, and
 * React warns about them), `HomeMotion` sets the attribute instead and the
 * fonts are already there.
 */
export default function MotionInit() {
  return (
    <script
      type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
      suppressHydrationWarning
      dangerouslySetInnerHTML={{ __html: MOTION_INIT_SCRIPT + FONT_WAIT_SCRIPT }}
    />
  );
}
