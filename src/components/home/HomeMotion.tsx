"use client";

import { useEffect } from "react";

const ROOT_SELECTOR = "[data-home-motion]";
const REVEAL_SETTLE_MS = 1500;
const TILT_MAX_DEG = 7;
const MAGNET_PULL = 0.28;

/**
 * Drives the home page motion defined in `home-motion.css`:
 * scroll reveals, the hero pointer light, 3D tilt cards and magnetic buttons.
 * Renders nothing. Does nothing when the visitor asks for reduced motion.
 */
export default function HomeMotion() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>(ROOT_SELECTOR);
    if (!root) return;
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;

    const finePointer = window.matchMedia(
      "(hover: hover) and (pointer: fine)",
    ).matches;
    const cleanups: Array<() => void> = [];
    const timers = new Set<number>();
    const bound = new WeakSet<Element>();

    // ── Scroll reveals ─────────────────────────────────────────────────────
    const markDone = (el: Element) => {
      const delay =
        Number.parseFloat(getComputedStyle(el).getPropertyValue("--d")) || 0;
      const timer = window.setTimeout(() => {
        timers.delete(timer);
        el.setAttribute("data-anim-done", "");
      }, delay + REVEAL_SETTLE_MS);
      timers.add(timer);
    };

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          entry.target.setAttribute("data-inview", "");
          markDone(entry.target);
          observer.unobserve(entry.target);
        }
      },
      { rootMargin: "0px 0px -10% 0px", threshold: 0.1 },
    );
    cleanups.push(() => observer.disconnect());

    // ── 3D tilt cards ──────────────────────────────────────────────────────
    const bindTilt = (el: HTMLElement) => {
      let frame = 0;
      const onMove = (event: PointerEvent) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const rect = el.getBoundingClientRect();
          const x = (event.clientX - rect.left) / rect.width;
          const y = (event.clientY - rect.top) / rect.height;
          el.style.setProperty(
            "--ry",
            ((x - 0.5) * 2 * TILT_MAX_DEG).toFixed(2),
          );
          el.style.setProperty(
            "--rx",
            ((0.5 - y) * 2 * TILT_MAX_DEG).toFixed(2),
          );
          el.style.setProperty("--gx", `${(x * 100).toFixed(1)}%`);
          el.style.setProperty("--gy", `${(y * 100).toFixed(1)}%`);
          el.style.setProperty("--lift", "1");
        });
      };
      const onLeave = () => {
        cancelAnimationFrame(frame);
        el.style.setProperty("--rx", "0");
        el.style.setProperty("--ry", "0");
        el.style.setProperty("--lift", "0");
      };
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerleave", onLeave);
      cleanups.push(() => {
        cancelAnimationFrame(frame);
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerleave", onLeave);
      });
    };

    // ── Magnetic buttons ───────────────────────────────────────────────────
    const bindMagnet = (el: HTMLElement) => {
      const onMove = (event: PointerEvent) => {
        const rect = el.getBoundingClientRect();
        const dx = event.clientX - (rect.left + rect.width / 2);
        const dy = event.clientY - (rect.top + rect.height / 2);
        el.style.setProperty("--tx", (dx * MAGNET_PULL).toFixed(1));
        el.style.setProperty("--ty", (dy * MAGNET_PULL).toFixed(1));
      };
      const onLeave = () => {
        el.style.setProperty("--tx", "0");
        el.style.setProperty("--ty", "0");
      };
      el.addEventListener("pointermove", onMove);
      el.addEventListener("pointerleave", onLeave);
      cleanups.push(() => {
        el.removeEventListener("pointermove", onMove);
        el.removeEventListener("pointerleave", onLeave);
      });
    };

    // Sections stream in after the first paint, so bind again as they arrive.
    const bindAll = (isFirstPass: boolean) => {
      root.querySelectorAll<HTMLElement>("[data-anim]").forEach((el) => {
        if (bound.has(el)) return;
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
        observer.observe(el);
      });

      if (!finePointer) return;
      root.querySelectorAll<HTMLElement>("[data-tilt]").forEach((el) => {
        if (bound.has(el)) return;
        bound.add(el);
        bindTilt(el);
      });
      root.querySelectorAll<HTMLElement>("[data-magnetic]").forEach((el) => {
        if (bound.has(el)) return;
        bound.add(el);
        bindMagnet(el);
      });
    };

    bindAll(true);
    root.classList.add("hm-ready");
    cleanups.push(() => root.classList.remove("hm-ready"));

    const mutations = new MutationObserver(() => bindAll(false));
    mutations.observe(root, { childList: true, subtree: true });
    cleanups.push(() => mutations.disconnect());

    // ── Hero pointer light and parallax ────────────────────────────────────
    const hero = root.querySelector<HTMLElement>("[data-hero]");
    if (hero && finePointer) {
      let frame = 0;
      const onMove = (event: PointerEvent) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const rect = hero.getBoundingClientRect();
          const x = (event.clientX - rect.left) / rect.width;
          const y = (event.clientY - rect.top) / rect.height;
          hero.style.setProperty("--mx", `${(x * 100).toFixed(1)}%`);
          hero.style.setProperty("--my", `${(y * 100).toFixed(1)}%`);
          hero.style.setProperty("--px", ((x - 0.5) * 2).toFixed(3));
          hero.style.setProperty("--py", ((y - 0.5) * 2).toFixed(3));
          hero.setAttribute("data-pointer", "");
        });
      };
      const onLeave = () => {
        cancelAnimationFrame(frame);
        hero.style.setProperty("--px", "0");
        hero.style.setProperty("--py", "0");
        hero.removeAttribute("data-pointer");
      };
      hero.addEventListener("pointermove", onMove);
      hero.addEventListener("pointerleave", onLeave);
      cleanups.push(() => {
        cancelAnimationFrame(frame);
        hero.removeEventListener("pointermove", onMove);
        hero.removeEventListener("pointerleave", onLeave);
      });
    }

    return () => {
      timers.forEach((timer) => window.clearTimeout(timer));
      cleanups.forEach((cleanup) => cleanup());
    };
  }, []);

  return null;
}
