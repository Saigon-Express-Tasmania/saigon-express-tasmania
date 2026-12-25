const TILT_MAX_DEG = 7;
const MAGNET_PULL = 0.28;

/** Runs `onMove` at most once per frame while the pointer is over `el`. */
function follow(
  el: HTMLElement,
  onMove: (event: PointerEvent, rect: DOMRect) => void,
  onLeave: () => void,
): () => void {
  let frame = 0;
  const move = (event: PointerEvent) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() =>
      onMove(event, el.getBoundingClientRect()),
    );
  };
  const leave = () => {
    cancelAnimationFrame(frame);
    onLeave();
  };
  el.addEventListener("pointermove", move);
  el.addEventListener("pointerleave", leave);
  return () => {
    leave();
    el.removeEventListener("pointermove", move);
    el.removeEventListener("pointerleave", leave);
  };
}

/** 3D tilt cards: feeds `--rx` / `--ry` / `--gx` / `--gy` / `--lift`. */
function bindTilt(el: HTMLElement): () => void {
  const set = (name: string, value: string) => el.style.setProperty(name, value);
  return follow(
    el,
    (event, rect) => {
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      set("--ry", ((x - 0.5) * 2 * TILT_MAX_DEG).toFixed(2));
      set("--rx", ((0.5 - y) * 2 * TILT_MAX_DEG).toFixed(2));
      set("--gx", `${(x * 100).toFixed(1)}%`);
      set("--gy", `${(y * 100).toFixed(1)}%`);
      set("--lift", "1");
    },
    () => {
      set("--rx", "0");
      set("--ry", "0");
      set("--lift", "0");
    },
  );
}

/** Buttons that lean towards the pointer. */
function bindMagnet(el: HTMLElement): () => void {
  return follow(
    el,
    (event, rect) => {
      const dx = event.clientX - (rect.left + rect.width / 2);
      const dy = event.clientY - (rect.top + rect.height / 2);
      el.style.setProperty("--tx", (dx * MAGNET_PULL).toFixed(1));
      el.style.setProperty("--ty", (dy * MAGNET_PULL).toFixed(1));
    },
    () => {
      el.style.setProperty("--tx", "0");
      el.style.setProperty("--ty", "0");
    },
  );
}

/** The hero's soft light and the small drift of its seal. */
function bindHeroLight(hero: HTMLElement): () => void {
  return follow(
    hero,
    (event, rect) => {
      const x = (event.clientX - rect.left) / rect.width;
      const y = (event.clientY - rect.top) / rect.height;
      hero.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
      hero.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
      hero.style.setProperty("--px", ((x - 0.5) * 2).toFixed(3));
      hero.style.setProperty("--py", ((y - 0.5) * 2).toFixed(3));
      hero.setAttribute("data-pointer", "");
    },
    () => {
      hero.style.setProperty("--px", "0");
      hero.style.setProperty("--py", "0");
      hero.removeAttribute("data-pointer");
    },
  );
}

/** Everything that answers a mouse. Does nothing on touch screens. */
export function startPointerEffects(root: HTMLElement): () => void {
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) {
    return () => {};
  }
  const cleanups = [
    ...[...root.querySelectorAll<HTMLElement>("[data-tilt]")].map(bindTilt),
    ...[...root.querySelectorAll<HTMLElement>("[data-magnetic]")].map(bindMagnet),
    ...[...root.querySelectorAll<HTMLElement>("[data-hero]")].map(bindHeroLight),
  ];
  return () => cleanups.forEach((cleanup) => cleanup());
}
