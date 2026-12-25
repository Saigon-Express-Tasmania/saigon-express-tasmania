/** Half the van's length plus a gap: how far from the button it parks. */
const PARKING_PX = 60;
/** The van starts out of sight, past the edge of the section. */
const START_OUTSIDE_PX = 130;
const WHEEL_RADIUS_PX = 8.5;
/** The drive takes this much of the window's height in scrolling. */
const DRIVE_SCREENS = 0.19;
/** How quickly the van catches up with the scroll position, per second. */
const CATCH_UP = 3.2;

/** Where an element rests in `ancestor`, leaving out any transform on the way. */
function restingPlace(el: HTMLElement, ancestor: HTMLElement) {
  let left = 0;
  let top = 0;
  let current: Element | null = el;
  while (current instanceof HTMLElement && current !== ancestor) {
    left += current.offsetLeft;
    top += current.offsetTop;
    current = current.offsetParent;
  }
  return { right: left + el.offsetWidth, bottom: top + el.offsetHeight };
}

/**
 * Lays the dashed road from the right edge of the section to its button, and
 * drives the van along it as the button scrolls up into view. The van never
 * reverses: once there it stays, until the section has left the screen below.
 */
export function startRoad(road: SVGSVGElement): () => void {
  const section = road.parentElement;
  const button = section?.querySelector<HTMLElement>("[data-road-end]");
  const van = road.querySelector<SVGGElement>("[data-road-van]");
  const paths = [...road.querySelectorAll<SVGPathElement>("[data-road-path]")];
  if (!section || !button || !van || paths.length === 0) return () => {};
  const wheels = [...road.querySelectorAll<SVGGElement>("[data-road-wheel]")];

  let length = 0;
  let target = 0;
  let shown = 0;
  let frame = 0;
  let lastTime = 0;

  const place = () => {
    const at = shown * length;
    const point = paths[0].getPointAtLength(at);
    const ahead = paths[0].getPointAtLength(Math.min(at + 2, length));
    const behind = paths[0].getPointAtLength(Math.max(at - 2, 0));
    // The van is drawn facing left, the way the road runs.
    const slope = Math.atan2(behind.y - ahead.y, behind.x - ahead.x) * (180 / Math.PI);
    van.setAttribute(
      "transform",
      `translate(${point.x.toFixed(1)} ${point.y.toFixed(1)}) rotate(${slope.toFixed(2)})`,
    );
    const turn = (-at / WHEEL_RADIUS_PX) * (180 / Math.PI);
    wheels.forEach((wheel) => wheel.setAttribute("transform", `rotate(${turn.toFixed(1)})`));
    road.style.setProperty("--driven", shown.toFixed(4));
  };

  const layOut = () => {
    const end = restingPlace(button, section);
    const endX = end.right + PARKING_PX;
    const endY = end.bottom - 3;
    const startX = section.offsetWidth + START_OUTSIDE_PX;
    const dip = Math.min(44, (section.offsetHeight - end.bottom) * 0.42);
    const reach = (startX - endX) * 0.45;
    const d =
      `M${startX} ${endY + dip}` +
      `C${startX - reach} ${endY + dip} ${endX + reach} ${endY} ${endX} ${endY}`;
    paths.forEach((path) => path.setAttribute("d", d));
    length = paths[0].getTotalLength();
    road.setAttribute("data-ready", "");
    place();
  };

  const tick = (now: number) => {
    const dt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    shown += (target - shown) * (1 - Math.exp(-dt * CATCH_UP));
    if (target - shown < 0.002) shown = target;
    place();
    const isDriving = shown < target;
    road.toggleAttribute("data-driving", isDriving);
    if (shown === 1) button.setAttribute("data-arrived", "");
    frame = isDriving ? requestAnimationFrame(tick) : 0;
  };

  const onScroll = () => {
    const { top, height } = button.getBoundingClientRect();
    const risen = window.innerHeight - (top + height / 2);
    if (risen < -window.innerHeight * 0.5) {
      if (shown > 0) {
        target = shown = 0;
        button.removeAttribute("data-arrived");
        place();
      }
      return;
    }
    const progress = risen / (window.innerHeight * DRIVE_SCREENS);
    target = Math.max(target, Math.min(1, progress));
    if (target > shown && !frame) {
      lastTime = performance.now();
      frame = requestAnimationFrame(tick);
    }
  };

  const resize = new ResizeObserver(layOut);
  resize.observe(road);
  layOut();
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  return () => {
    resize.disconnect();
    window.removeEventListener("scroll", onScroll);
    cancelAnimationFrame(frame);
    road.removeAttribute("data-driving");
  };
}
