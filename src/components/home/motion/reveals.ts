/** Longest reveal transition; after it, hover transitions lose their delay. */
const REVEAL_SETTLE_MS = 1500;
/** Blocks marked `data-anim-late` wait until this much of them is visible. */
const LATE_THRESHOLD = 0.35;

/**
 * Marks each `[data-anim]` block with `data-inview` the first time it scrolls
 * into view; the stylesheets do the rest. Returns a function that stops it.
 */
export function startReveals(root: HTMLElement): () => void {
  const timers = new Set<number>();
  const bound = new WeakSet<Element>();

  const markDone = (el: Element) => {
    const delay =
      Number.parseFloat(getComputedStyle(el).getPropertyValue("--d")) || 0;
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      el.setAttribute("data-anim-done", "");
    }, delay + REVEAL_SETTLE_MS);
    timers.add(timer);
  };

  const observe = (threshold: number) => {
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.setAttribute("data-inview", "");
          markDone(entry.target);
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold },
    );
    return observer;
  };
  const observer = observe(0.1);
  const lateObserver = observe(LATE_THRESHOLD);

  const bindAll = (isFirstPass: boolean) => {
    root.querySelectorAll<HTMLElement>("[data-anim]").forEach((el) => {
      if (bound.has(el) || el.hasAttribute("data-inview")) return;
      bound.add(el);

      // Whatever is already on screen stays put: no flash on load.
      if (isFirstPass) {
        const rect = el.getBoundingClientRect();
        if (rect.top < window.innerHeight && rect.bottom > 0) {
          el.setAttribute("data-inview", "");
          el.setAttribute("data-anim-done", "");
          return;
        }
      }
      (el.hasAttribute("data-anim-late") ? lateObserver : observer).observe(el);
    });
  };

  bindAll(true);
  root.classList.add("hm-ready");

  // Blocks can arrive after the first paint, so look again when they do.
  const mutations = new MutationObserver(() => bindAll(false));
  mutations.observe(root, { childList: true, subtree: true });

  return () => {
    mutations.disconnect();
    observer.disconnect();
    lateObserver.disconnect();
    timers.forEach((timer) => window.clearTimeout(timer));
    root.classList.remove("hm-ready");
  };
}

/**
 * Pauses the endless loops of every section that is off screen
 * (`data-offscreen`, see home-motion.css).
 */
export function startOffscreenPause(root: HTMLElement): () => void {
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        entry.target.toggleAttribute("data-offscreen", !entry.isIntersecting);
      }
    },
    { rootMargin: "80px 0px" },
  );
  const sections = [...root.children];
  sections.forEach((section) => observer.observe(section));

  return () => {
    observer.disconnect();
    sections.forEach((section) => section.removeAttribute("data-offscreen"));
  };
}
