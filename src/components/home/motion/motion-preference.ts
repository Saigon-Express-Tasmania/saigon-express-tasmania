/**
 * Is the home page allowed to move?
 *
 * The visitor's own choice (the Pause/Play button in the hero) wins and is
 * remembered in this browser. Until they choose, the device decides: with
 * "reduce motion" switched on the page starts paused.
 *
 * The answer is written to `data-motion` on the page's root element, and every
 * animation in the home page's stylesheets hangs on `[data-motion="on"]`.
 * Without JavaScript the attribute is missing and the page is simply still.
 */
export type MotionState = "on" | "off";

export const MOTION_ROOT_SELECTOR = "[data-home-motion]";

const STORAGE_KEY = "saigon-home-motion";
const CHANGE_EVENT = "home-motion-change";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Runs inline as the first child of the root element, before anything below it
 * is painted, so a page that starts paused never flashes its animations. It
 * also answers the Pause/Play button until React does (`data-ready`, set by
 * MotionToggle): on a slow connection that can take seconds. It listens on the
 * window because React stops clicks at the document until it has started.
 * Keep it in step with `getMotionState` and `setMotionState`.
 */
export const MOTION_INIT_SCRIPT = `(function(root){
var key="${STORAGE_KEY}",state;
try{state=localStorage.getItem(key)}catch(e){}
root.dataset.motion=state==="on"||state==="off"?state:matchMedia("${REDUCED_MOTION_QUERY}").matches?"off":"on";
addEventListener("click",function(event){
var button=event.target.closest&&event.target.closest("[data-motion-toggle]");
if(!button||button.dataset.ready)return;
event.stopPropagation();
state=root.dataset.motion==="on"?"off":"on";
root.dataset.motion=state;
try{localStorage.setItem(key,state)}catch(e){}
},true)})(document.currentScript.parentElement);`;

/** Keeps the choice for this visit when the browser blocks storage. */
let choiceThisVisit: MotionState | null = null;

function savedChoice(): MotionState | null {
  try {
    const value = window.localStorage.getItem(STORAGE_KEY);
    if (value === "on" || value === "off") return value;
  } catch {
    // Blocked storage (some private windows): use this visit's choice.
  }
  return choiceThisVisit;
}

export function getMotionState(): MotionState {
  const saved = savedChoice();
  if (saved) return saved;
  return window.matchMedia(REDUCED_MOTION_QUERY).matches ? "off" : "on";
}

export function setMotionState(state: MotionState): void {
  choiceThisVisit = state;
  try {
    window.localStorage.setItem(STORAGE_KEY, state);
  } catch {
    // Not remembered for next time, but it still applies to this visit.
  }
  window.dispatchEvent(
    new CustomEvent<MotionState>(CHANGE_EVENT, { detail: state }),
  );
}

/** Called when the visitor, another tab or the device's setting changes it. */
export function subscribeToMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  window.addEventListener(CHANGE_EVENT, onChange);
  window.addEventListener("storage", onChange);
  query.addEventListener("change", onChange);
  return () => {
    window.removeEventListener(CHANGE_EVENT, onChange);
    window.removeEventListener("storage", onChange);
    query.removeEventListener("change", onChange);
  };
}
