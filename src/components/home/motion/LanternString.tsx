import { Fragment, type CSSProperties } from "react";

/** Silk colours: the brand palette, with a plum light enough to glow. */
const SILK = {
  red: "#d5183a",
  gold: "#f5a623",
  green: "#1f8a54",
  teal: "#0f8893",
  plum: "#9c2f78",
} as const;

const VIEW_BOX = "0 0 120 196";

type Silk = keyof typeof SILK;
type Shape = "bulb" | "globe" | "diamond";

/**
 * Right half of each silk body, as the numbers of an SVG path between the two
 * caps (y 28 to 120, centre line at x = 60). The left half and the bamboo ribs
 * are the same curve, mirrored or pulled towards the centre.
 */
const HALF_BODY: Record<Shape, number[][]> = {
  bulb: [[73, 28], [105, 35, 118, 62, 105, 88], [96, 106, 77, 108, 71, 120]],
  globe: [[74, 28], [112, 36, 112, 112, 74, 120]],
  diamond: [[72, 28], [76, 46, 98, 54, 112, 68], [100, 84, 78, 96, 70, 120]],
};

/** One rib: the half outline with its distance from the centre scaled by `k`. */
function rib(shape: Shape, k: number): string {
  const [start, ...curves] = HALF_BODY[shape].map((point) =>
    point.map((n, i) => (i % 2 === 0 ? Math.round((60 + (n - 60) * k) * 10) / 10 : n)),
  );
  return `M${start.join(" ")}${curves.map((c) => `C${c.join(" ")}`).join("")}`;
}

/** The closed outline: down the right side, back up the left. */
function outline(shape: Shape): string {
  const [start, ...curves] = HALF_BODY[shape];
  const points = [start, ...curves.flatMap((c) => [c.slice(0, 2), c.slice(2, 4), c.slice(4, 6)])];
  const left = points.map(([x, y]) => [120 - x, y]).reverse();
  const back = left.slice(1).reduce<string>(
    (path, [x, y], i) => `${path}${i % 3 === 0 ? "C" : " "}${x} ${y}`,
    "",
  );
  return `${rib(shape, 1)}L${left[0].join(" ")}${back}Z`;
}

const RIBS = [-0.72, -0.36, 0, 0.36, 0.72];
const SHAPES = Object.keys(HALF_BODY) as Shape[];

/**
 * The lantern drawings, used by every `<Lantern>` on the page. Render once.
 * `--silk` (set on each lantern) reaches the shapes through `<use>`.
 */
export function LanternSymbols() {
  return (
    <svg className="absolute h-0 w-0 overflow-hidden" aria-hidden>
      <defs>
        <linearGradient id="hm-silk-shade">
          <stop offset="0" stopColor="#1b0612" stopOpacity=".62" />
          <stop offset=".36" stopColor="#1b0612" stopOpacity=".08" />
          <stop offset=".6" stopColor="#1b0612" stopOpacity="0" />
          <stop offset="1" stopColor="#1b0612" stopOpacity=".56" />
        </linearGradient>
        <radialGradient id="hm-silk-lit" cy=".56" r=".56">
          <stop offset="0" stopColor="#fffbe6" />
          <stop offset=".3" stopColor="#ffe9a6" stopOpacity=".9" />
          <stop offset=".72" stopColor="#ffc24a" stopOpacity=".34" />
          <stop offset="1" stopColor="#ffb02e" stopOpacity=".1" />
        </radialGradient>
      </defs>
      {SHAPES.map((shape) => (
        <Fragment key={shape}>
          <symbol id={`hm-silk-${shape}`} viewBox={VIEW_BOX}>
            <path d={outline(shape)} fill="var(--silk)" />
            <path d={outline(shape)} fill="url(#hm-silk-shade)" />
          </symbol>
          <symbol id={`hm-light-${shape}`} viewBox={VIEW_BOX}>
            <path d={outline(shape)} fill="url(#hm-silk-lit)" />
          </symbol>
          <symbol id={`hm-ribs-${shape}`} viewBox={VIEW_BOX}>
            <path
              d={RIBS.map((k) => rib(shape, k)).join("")}
              fill="none"
              stroke="#2a0b14"
              strokeOpacity=".34"
              strokeWidth="1.4"
            />
          </symbol>
        </Fragment>
      ))}
      <symbol id="hm-lantern-frame" viewBox={VIEW_BOX}>
        <path d="M60 0V19" stroke="#2a1410" strokeWidth="2.5" />
        <path d="M43 29 49 18H71L77 29ZM47 119H73L69 130H51Z" fill="#3b2013" />
        <path d="M43 29H77M47 119H73" stroke="#ffc94d" strokeWidth="2.2" />
        <path d="M60 130V141" stroke="#ffc94d" strokeWidth="2" />
        <circle cx="60" cy="144" r="4.6" fill="#ffc94d" />
        <path
          d="M55 148H65C66 163 67 178 70 194H50C53 178 54 163 55 148Z"
          fill="var(--silk)"
        />
        <path
          d="M57.5 152 55 193M60 152V193M62.5 152 65 193"
          stroke="#1b0612"
          strokeOpacity=".3"
        />
      </symbol>
    </svg>
  );
}

type LanternProps = {
  shape: Shape;
  silk: Silk;
  className?: string;
  style?: CSSProperties;
};

/** One lantern. The outer element hangs and swings; the inner one sways. */
export function Lantern({ shape, silk, className = "", style }: LanternProps) {
  return (
    <span
      className={`hm-lantern ${className}`}
      style={{ "--silk": SILK[silk], ...style } as CSSProperties}
    >
      <span className="hm-lantern-sway">
        <span className="hm-lantern-halo" />
        <svg viewBox={VIEW_BOX}>
          <use href={`#hm-silk-${shape}`} />
          <use href={`#hm-light-${shape}`} className="hm-lantern-light" />
          <use href={`#hm-ribs-${shape}`} />
          <use href="#hm-lantern-frame" />
        </svg>
      </span>
    </span>
  );
}

/** The string itself, in a 1000 × 120 box: x stretches with the hero, y is in px. */
const STRING = [[0, 8], [280, 96], [640, 118], [1000, 2]] as const;
const STRING_HEIGHT = 120;

function pointOnString(t: number): { x: number; y: number } {
  const u = 1 - t;
  const at = (axis: 0 | 1) =>
    u ** 3 * STRING[0][axis] +
    3 * u * u * t * STRING[1][axis] +
    3 * u * t * t * STRING[2][axis] +
    t ** 3 * STRING[3][axis];
  return { x: at(0) / 10, y: at(1) };
}

/**
 * Small and far away on the left, large and close on the right, where there is
 * no text. hero.css leaves out the `far` and `small` ones where they don't fit.
 */
const LANTERNS: Array<{
  t: number;
  width: number;
  shape: Shape;
  silk: Silk;
  size?: "far" | "small";
}> = [
  { t: 0.07, width: 34, shape: "globe", silk: "red", size: "far" },
  { t: 0.2, width: 41, shape: "bulb", silk: "gold", size: "far" },
  { t: 0.33, width: 50, shape: "diamond", silk: "teal", size: "small" },
  { t: 0.46, width: 61, shape: "globe", silk: "plum" },
  { t: 0.58, width: 75, shape: "bulb", silk: "red" },
  { t: 0.7, width: 92, shape: "diamond", silk: "green" },
  { t: 0.815, width: 113, shape: "globe", silk: "gold" },
  { t: 0.93, width: 138, shape: "bulb", silk: "red" },
];

/**
 * A string of Hội An silk lanterns across the top of the hero. They light up
 * one after another when the page opens; `lanterns.ts` makes them swing when
 * the pointer brushes past or the page scrolls. Decoration only.
 */
export default function LanternString() {
  const [start, c1, c2, end] = STRING;
  return (
    <div className="hm-lanterns" data-lanterns aria-hidden>
      <svg
        className="hm-string"
        viewBox={`0 0 1000 ${STRING_HEIGHT}`}
        preserveAspectRatio="none"
      >
        <path d={`M${start.join(" ")}C${c1.join(" ")} ${c2.join(" ")} ${end.join(" ")}`} />
      </svg>
      {LANTERNS.map(({ t, width, shape, silk, size }, i) => {
        const { x, y } = pointOnString(t);
        return (
          <Lantern
            key={t}
            shape={shape}
            silk={silk}
            className={size ? `hm-lantern-${size}` : undefined}
            style={
              {
                "--x": `${x.toFixed(2)}%`,
                "--y": (y / STRING_HEIGHT).toFixed(3),
                "--w": width,
                "--i": i,
              } as CSSProperties
            }
          />
        );
      })}
    </div>
  );
}
