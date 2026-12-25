/** How strongly a lantern is pulled back upright, and how fast it settles. */
const STIFFNESS = 26;
const DAMPING = 1.9;
const MAX_ANGLE_DEG = 26;
/** The pointer pushes lanterns within this distance (px) of its path. */
const REACH_PX = 190;
const POINTER_PUSH = 0.62;
const SCROLL_PUSH = 0.5;

type Pendulum = {
  el: HTMLElement;
  /** Centre of the silk body, relative to the rope's box. */
  x: number;
  y: number;
  /** Long lanterns swing slower. */
  length: number;
  angle: number;
  speed: number;
};

/**
 * Makes the hero's lanterns swing like real ones: brushed by the pointer, or
 * jolted when the page scrolls. The loop stops by itself once they hang still.
 * Returns a function that undoes everything.
 */
export function startLanterns(rope: HTMLElement, hero: HTMLElement): () => void {
  let lanterns: Pendulum[] = [];
  let frame = 0;
  let lastTime = 0;
  let lastScroll = window.scrollY;
  let pointer: { x: number; y: number; time: number } | null = null;

  const measure = () => {
    lanterns = [...rope.querySelectorAll<HTMLElement>(".hm-lantern")]
      .filter((el) => el.offsetWidth > 0)
      .map((el) => ({
        el,
        // Its middle: the stylesheet centres each lantern on its `left`.
        x: el.offsetLeft,
        y: el.offsetTop + el.offsetHeight * 0.38,
        length: Math.max(0.7, el.offsetHeight / 150),
        angle: 0,
        speed: 0,
      }));
  };

  const tick = (time: number) => {
    const dt = Math.min((time - lastTime) / 1000, 1 / 30);
    lastTime = time;
    let moving = false;
    for (const lantern of lanterns) {
      lantern.speed +=
        (-STIFFNESS * lantern.angle) / lantern.length * dt -
        DAMPING * lantern.speed * dt;
      lantern.angle = Math.max(
        -MAX_ANGLE_DEG,
        Math.min(MAX_ANGLE_DEG, lantern.angle + lantern.speed * dt),
      );
      if (Math.abs(lantern.angle) > 0.05 || Math.abs(lantern.speed) > 0.4) {
        moving = true;
      } else {
        lantern.angle = 0;
        lantern.speed = 0;
      }
      lantern.el.style.rotate = `${lantern.angle.toFixed(2)}deg`;
    }
    frame = moving ? requestAnimationFrame(tick) : 0;
  };

  const wake = () => {
    if (frame) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  };

  const onPointerMove = (event: PointerEvent) => {
    const box = rope.getBoundingClientRect();
    const now = { x: event.clientX - box.left, y: event.clientY - box.top, time: event.timeStamp };
    if (pointer && now.time > pointer.time) {
      const dx = now.x - pointer.x;
      for (const lantern of lanterns) {
        const distance = Math.hypot(lantern.x - now.x, lantern.y - now.y);
        if (distance > REACH_PX) continue;
        // A lantern hangs from above: pushing it right turns it anticlockwise.
        lantern.speed -= dx * POINTER_PUSH * (1 - distance / REACH_PX);
      }
      wake();
    }
    pointer = now;
  };
  const onPointerLeave = () => {
    pointer = null;
  };

  const onScroll = () => {
    const delta = window.scrollY - lastScroll;
    lastScroll = window.scrollY;
    if (window.scrollY > hero.offsetHeight) return;
    const jolt = Math.max(-40, Math.min(40, delta)) * SCROLL_PUSH;
    lanterns.forEach((lantern, i) => {
      lantern.speed += jolt * (i % 2 === 0 ? 1 : -0.8) / lantern.length;
    });
    wake();
  };

  measure();
  const resize = new ResizeObserver(measure);
  resize.observe(rope);
  hero.addEventListener("pointermove", onPointerMove);
  hero.addEventListener("pointerleave", onPointerLeave);
  window.addEventListener("scroll", onScroll, { passive: true });

  return () => {
    cancelAnimationFrame(frame);
    resize.disconnect();
    hero.removeEventListener("pointermove", onPointerMove);
    hero.removeEventListener("pointerleave", onPointerLeave);
    window.removeEventListener("scroll", onScroll);
    for (const { el } of lanterns) el.style.removeProperty("rotate");
  };
}
