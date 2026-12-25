/** Scroll speed (px per frame) that doubles the ribbons' pace. */
const SPEED_UNIT = 12;
const MAX_BOOST = 6;
const MAX_LEAN_DEG = 14;

/**
 * Speeds the ribbons up with the page's scroll speed and makes their text lean
 * into it, then lets both settle. Idle, the ribbons are plain CSS animations.
 */
export function startTicker(ticker: HTMLElement): () => void {
  const sets = [...ticker.querySelectorAll<HTMLElement>(".hm-ticker-set")];
  let frame = 0;
  let speed = 0;
  let lastScroll = window.scrollY;

  const apply = (value: number) => {
    const boost = Math.min(Math.abs(value) / SPEED_UNIT, MAX_BOOST);
    for (const set of sets) {
      for (const animation of set.getAnimations()) {
        animation.playbackRate = 1 + boost;
      }
    }
    const lean = Math.max(-1, Math.min(1, value / (SPEED_UNIT * 4)));
    ticker.style.setProperty("--lean", `${(lean * MAX_LEAN_DEG).toFixed(2)}deg`);
  };

  const tick = () => {
    const delta = window.scrollY - lastScroll;
    lastScroll = window.scrollY;
    speed += (delta - speed) * 0.14;
    if (Math.abs(speed) < 0.15 && delta === 0) {
      speed = 0;
      frame = 0;
      apply(0);
      return;
    }
    apply(speed);
    frame = requestAnimationFrame(tick);
  };

  const onScroll = () => {
    if (frame) return;
    // Only while the ribbons are on screen.
    const rect = ticker.getBoundingClientRect();
    if (rect.top > window.innerHeight + 80 || rect.bottom < -80) {
      lastScroll = window.scrollY;
      return;
    }
    frame = requestAnimationFrame(tick);
  };

  window.addEventListener("scroll", onScroll, { passive: true });
  return () => {
    window.removeEventListener("scroll", onScroll);
    cancelAnimationFrame(frame);
    apply(0);
    ticker.style.removeProperty("--lean");
  };
}
