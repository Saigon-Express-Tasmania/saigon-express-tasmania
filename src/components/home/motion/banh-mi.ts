/**
 * How far through the held scene (0 to 1) each `[data-bm-step]` appears: the
 * title, the five ingredients, then the button.
 */
const HELD_STEPS = [0.31, 0.38, 0.46, 0.54, 0.62, 0.7, 0.8];
/** From here on the photo covers the copy, so its button takes no clicks. */
const HELD_OPEN = 0.18;

/** Where the scene isn't held, the steps follow each other once it is in view. */
const FREE_FIRST_MS = 250;
const FREE_STEP_MS = 230;

/** Names the bánh mì's ingredients one by one (`data-on`, see banh-mi.css). */
export function startBanhMi(section: HTMLElement): () => void {
  const stage = section.querySelector<HTMLElement>("[data-bm-stage]");
  const box = section.querySelector<HTMLElement>("[data-bm-box]");
  const steps = [...section.querySelectorAll<HTMLElement>("[data-bm-step]")];
  if (!stage || !box) return () => {};

  let timers: number[] = [];
  let frame = 0;
  let seen = false;

  // The stylesheet decides, from the screen and what the browser can do.
  const isHeld = () => getComputedStyle(stage).position === "sticky";
  const clearTimers = () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    timers = [];
  };

  const update = () => {
    frame = 0;
    if (isHeld()) {
      clearTimers();
      const room = section.offsetHeight - stage.offsetHeight;
      const travelled =
        stage.getBoundingClientRect().top - section.getBoundingClientRect().top;
      const progress = travelled / room;
      steps.forEach((step, i) => {
        step.toggleAttribute("data-on", progress >= HELD_STEPS[i]);
      });
      section.toggleAttribute("data-open", progress >= HELD_OPEN);
    } else if (seen && timers.length === 0) {
      steps.forEach((step) => step.setAttribute("data-on", ""));
    }
  };
  const requestUpdate = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  const observer = new IntersectionObserver(
    (entries) => {
      if (seen || !entries.some((entry) => entry.isIntersecting)) return;
      seen = true;
      if (isHeld()) return;
      timers = steps.map((step, i) =>
        window.setTimeout(
          () => step.setAttribute("data-on", ""),
          FREE_FIRST_MS + i * FREE_STEP_MS,
        ),
      );
    },
    { threshold: 0.45 },
  );
  observer.observe(box);
  window.addEventListener("scroll", requestUpdate, { passive: true });
  window.addEventListener("resize", requestUpdate);
  requestUpdate();

  return () => {
    observer.disconnect();
    window.removeEventListener("scroll", requestUpdate);
    window.removeEventListener("resize", requestUpdate);
    cancelAnimationFrame(frame);
    clearTimers();
    steps.forEach((step) => step.removeAttribute("data-on"));
    section.removeAttribute("data-open");
  };
}
