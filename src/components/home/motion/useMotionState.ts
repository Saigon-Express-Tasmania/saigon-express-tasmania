"use client";

import { useSyncExternalStore } from "react";
import {
  getMotionState,
  subscribeToMotion,
  type MotionState,
} from "@/components/home/motion/motion-preference";

const onServer = (): MotionState => "on";

/** Whether the home page may move right now. Follows the hero's Pause/Play button. */
export function useMotionState(): MotionState {
  return useSyncExternalStore(subscribeToMotion, getMotionState, onServer);
}
