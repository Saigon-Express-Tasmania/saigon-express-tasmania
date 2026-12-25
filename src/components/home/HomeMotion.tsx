"use client";

import { useEffect, useLayoutEffect } from "react";
import { startBanhMi } from "@/components/home/motion/banh-mi";
import { startDeal } from "@/components/home/motion/deal";
import { startLanterns } from "@/components/home/motion/lanterns";
import {
  MOTION_ROOT_SELECTOR,
  getMotionState,
} from "@/components/home/motion/motion-preference";
import { startPointerEffects } from "@/components/home/motion/pointer";
import {
  startOffscreenPause,
  startReveals,
} from "@/components/home/motion/reveals";
import { startTicker } from "@/components/home/motion/ticker";
import { useMotionState } from "@/components/home/motion/useMotionState";

function motionRoot(): HTMLElement | null {
  return document.querySelector<HTMLElement>(MOTION_ROOT_SELECTOR);
}

/** Loads and starts an effect once any of its elements is about to show. */
function whenNear(
  elements: Iterable<Element>,
  start: () => Promise<() => void>,
): () => void {
  let stop: (() => void) | undefined;
  let isCancelled = false;
  const observer = new IntersectionObserver(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      start().then(
        (cleanup) => {
          if (isCancelled) cleanup();
          else stop = cleanup;
        },
        // Decoration that failed to load: the page is complete without it.
        () => {},
      );
    },
    { rootMargin: "900px 0px" },
  );
  for (const el of elements) observer.observe(el);
  return () => {
    isCancelled = true;
    observer.disconnect();
    stop?.();
  };
}

/** Starts every effect on the page and returns a function that ends them all. */
function startMotion(root: HTMLElement): () => void {
  const find = (selector: string) => root.querySelector<HTMLElement>(selector);
  const hero = find("[data-hero]");
  const lanterns = find("[data-lanterns]");
  const ticker = find("[data-ticker]");
  const banhMi = find("[data-banh-mi]");
  const road = root.querySelector<SVGSVGElement>("[data-road]");

  const cleanups = [
    // Before the reveals: it works out where the hidden tiles wait.
    startDeal(root),
    startReveals(root),
    startOffscreenPause(root),
    startPointerEffects(root),
    whenNear(root.querySelectorAll("[data-heat]"), async () => {
      const { startHeat } = await import("@/components/home/motion/heat");
      return startHeat(root);
    }),
  ];
  if (hero && lanterns) cleanups.push(startLanterns(lanterns, hero));
  if (ticker) cleanups.push(startTicker(ticker));
  if (banhMi) cleanups.push(startBanhMi(banhMi));
  if (road) {
    cleanups.push(
      whenNear([road], async () => {
        const { startRoad } = await import("@/components/home/motion/road");
        return startRoad(road);
      }),
    );
  }

  return () => cleanups.forEach((cleanup) => cleanup());
}

/**
 * Drives the home page motion defined in `home-motion.css` and `motion/`.
 * Renders nothing. Starts and stops with the hero's Pause/Play button, and
 * leaves the page exactly as the server sent it while motion is off.
 */
export default function HomeMotion() {
  const motion = useMotionState();

  // `motion` only says when to look again. While React takes over the server's
  // HTML it is always "on", so the real answer is read from the source.
  useLayoutEffect(() => {
    motionRoot()?.setAttribute("data-motion", getMotionState());
  }, [motion]);

  useEffect(() => {
    const root = motionRoot();
    if (!root || getMotionState() === "off") return;
    return startMotion(root);
  }, [motion]);

  return null;
}
