"use client";

import { Pause, Play } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import {
  getMotionState,
  setMotionState,
} from "@/components/home/motion/motion-preference";

type MotionToggleProps = {
  playLabel: string;
  pauseLabel: string;
};

/**
 * Pauses or plays everything that moves on the home page.
 *
 * Both states are in the HTML and the stylesheet shows the one that matches
 * `data-motion`, so the right one is there from the first paint.
 */
export default function MotionToggle({
  playLabel,
  pauseLabel,
}: MotionToggleProps) {
  const ref = useRef<HTMLButtonElement>(null);

  // From here on React answers the clicks, not the inline script.
  useLayoutEffect(() => {
    if (ref.current) ref.current.dataset.ready = "true";
  }, []);

  return (
    <button
      ref={ref}
      type="button"
      data-motion-toggle
      className="hm-toggle"
      onClick={() => setMotionState(getMotionState() === "on" ? "off" : "on")}
    >
      <span className="hm-toggle-pause" title={pauseLabel}>
        <Pause size={16} fill="currentColor" strokeWidth={0} aria-hidden />
        <span className="sr-only">{pauseLabel}</span>
      </span>
      <span className="hm-toggle-play">
        <Play size={14} fill="currentColor" aria-hidden />
        {/* On phones the words would need a row of their own. */}
        <span className="max-sm:sr-only">{playLabel}</span>
      </span>
    </button>
  );
}
