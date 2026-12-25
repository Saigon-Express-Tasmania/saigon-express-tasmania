import type { ComponentProps, CSSProperties } from "react";
import { Lantern } from "./LanternString";

/**
 * `x` in % of the card, `width` in px, `rise` and `from` in seconds. The faint
 * ones pass behind the text.
 */
const LANTERNS: Array<
  Pick<ComponentProps<typeof Lantern>, "shape" | "silk"> & {
    x: number;
    width: number;
    rise: number;
    from: number;
    faint?: boolean;
  }
> = [
  { x: 5, width: 74, rise: 19, from: 4, shape: "bulb", silk: "gold" },
  { x: 15, width: 46, rise: 25, from: 16, shape: "diamond", silk: "teal" },
  { x: 24, width: 32, rise: 30, from: 9, shape: "globe", silk: "red" },
  { x: 38, width: 26, rise: 34, from: 27, shape: "bulb", silk: "gold", faint: true },
  { x: 61, width: 28, rise: 32, from: 12, shape: "globe", silk: "plum", faint: true },
  { x: 75, width: 36, rise: 28, from: 22, shape: "bulb", silk: "gold" },
  { x: 85, width: 50, rise: 23, from: 6, shape: "globe", silk: "green" },
  { x: 94, width: 82, rise: 18, from: 11, shape: "bulb", silk: "red" },
];

/**
 * The hero's lanterns let go, rising behind the "Become a Partner" text. Each
 * starts part of the way up, so the card is never empty; paused, they hang
 * where they are. Needs `<LanternSymbols />` on the page.
 */
export default function FloatingLanterns() {
  return (
    <div className="hm-rising" aria-hidden>
      {LANTERNS.map(({ x, width, rise, from, shape, silk, faint }, i) => (
        <Lantern
          key={x}
          shape={shape}
          silk={silk}
          className={faint ? "hm-lantern-faint" : undefined}
          style={
            {
              "--x": `${x}%`,
              "--w": width,
              "--i": i,
              "--rise": `${rise}s`,
              "--from": `${-from}s`,
            } as CSSProperties
          }
        />
      ))}
    </div>
  );
}
