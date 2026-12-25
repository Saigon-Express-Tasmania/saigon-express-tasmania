/** The strip's everyday pace, in px per second. */
const CRUISE_PX_S = 24;
/** How quickly a flick slows back down to it, per second. */
const FRICTION = 2.4;
/** Held this long before letting go, a drag is a stop and not a flick. */
const FLICK_MS = 90;

/**
 * Moves an endless strip: it drifts by itself, and can be dragged or flicked
 * with a finger, a mouse or a trackpad. `track` holds the same cards twice.
 * Vertical swipes still scroll the page (`touch-action`, see reviews.css).
 */
export function startReviewStrip(
  viewport: HTMLElement,
  track: HTMLElement,
): () => void {
  let loop = track.scrollWidth / 2;
  // Carry on from where a paused visitor had scrolled to.
  let position = viewport.scrollLeft;
  viewport.scrollLeft = 0;
  let speed = 0;
  let isHovered = false;
  let drag: { x: number; time: number } | null = null;
  let frame = 0;
  let lastTime = 0;

  const tick = (now: number) => {
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    if (!drag) {
      const cruise = isHovered ? 0 : CRUISE_PX_S;
      speed += (cruise - speed) * (1 - Math.exp(-dt * FRICTION));
      position += speed * dt;
    }
    position = ((position % loop) + loop) % loop;
    track.style.transform = `translate3d(${-position.toFixed(2)}px, 0, 0)`;
    frame = requestAnimationFrame(tick);
  };

  const onDown = (event: PointerEvent) => {
    if (event.button !== 0) return;
    drag = { x: event.clientX, time: event.timeStamp };
    speed = 0;
    viewport.setPointerCapture(event.pointerId);
    viewport.setAttribute("data-dragging", "");
  };
  const onMove = (event: PointerEvent) => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dt = Math.max(1, event.timeStamp - drag.time) / 1000;
    position -= dx;
    speed += (-dx / dt - speed) * 0.5;
    drag = { x: event.clientX, time: event.timeStamp };
  };
  const onUp = (event: PointerEvent) => {
    if (!drag) return;
    if (event.timeStamp - drag.time > FLICK_MS) speed = 0;
    drag = null;
    viewport.removeAttribute("data-dragging");
  };
  const onHover = (event: PointerEvent) => {
    if (event.pointerType === "mouse") isHovered = event.type === "pointerenter";
  };
  const onWheel = (event: WheelEvent) => {
    if (Math.abs(event.deltaX) <= Math.abs(event.deltaY)) return;
    event.preventDefault();
    position += event.deltaX;
  };

  // Only runs while the strip is on screen.
  const observer = new IntersectionObserver((entries) => {
    cancelAnimationFrame(frame);
    if (!entries[entries.length - 1].isIntersecting) return;
    lastTime = performance.now();
    frame = requestAnimationFrame(tick);
  });
  observer.observe(viewport);
  const resize = new ResizeObserver(() => {
    loop = track.scrollWidth / 2;
  });
  resize.observe(track);

  viewport.addEventListener("pointerdown", onDown);
  viewport.addEventListener("pointermove", onMove);
  viewport.addEventListener("pointerup", onUp);
  viewport.addEventListener("pointercancel", onUp);
  viewport.addEventListener("pointerenter", onHover);
  viewport.addEventListener("pointerleave", onHover);
  viewport.addEventListener("wheel", onWheel, { passive: false });

  return () => {
    observer.disconnect();
    resize.disconnect();
    cancelAnimationFrame(frame);
    viewport.removeEventListener("pointerdown", onDown);
    viewport.removeEventListener("pointermove", onMove);
    viewport.removeEventListener("pointerup", onUp);
    viewport.removeEventListener("pointercancel", onUp);
    viewport.removeEventListener("pointerenter", onHover);
    viewport.removeEventListener("pointerleave", onHover);
    viewport.removeEventListener("wheel", onWheel);
    viewport.removeAttribute("data-dragging");
    // Hand the place over to normal scrolling.
    track.style.transform = "";
    viewport.scrollLeft = position;
  };
}
