import AppImage from "@/components/AppImage";
import SplitWords, { countWords } from "@/components/home/SplitWords";
import Link from "@/components/link";
import { ChevronRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import type { CSSProperties } from "react";

const PHOTO = "/manus-storage/crispyroastporkbanhmi_ce355122.jpg";

type Point = [x: number, y: number];

/** A label, and the spot on the photo it names. */
type Callout = {
  label: Point;
  spot: Point;
  /** Which edge of the label `label.x` stands for. Default: its middle. */
  align?: "start" | "end";
};

/**
 * The labels sit in two different boxes. `flow` (phones, or motion off) has the
 * photo across the middle and the labels above and below it. `wide` (the held
 * scene on large screens) is the photo itself, with the labels on top.
 */
const FLOW_BOX = { width: 390, height: 400 };
const WIDE_BOX = { width: 1600, height: 900 };

const INGREDIENTS: Array<{
  key: "pork" | "carrot" | "coriander" | "chilli" | "cucumber";
  dot: string;
  flow: Callout;
  wide: Callout;
}> = [
  {
    key: "pork",
    dot: "#b4622a",
    flow: { label: [18, 362], spot: [146, 247], align: "start" },
    wide: { label: [250, 770], spot: [617, 617] },
  },
  {
    key: "carrot",
    dot: "#f47c20",
    flow: { label: [12, 50], spot: [158, 184], align: "start" },
    wide: { label: [250, 330], spot: [667, 392] },
  },
  {
    key: "coriander",
    dot: "#2e9348",
    flow: { label: [205, 20], spot: [254, 158] },
    wide: { label: [860, 90], spot: [1012, 296] },
  },
  {
    key: "chilli",
    dot: "#c8102e",
    flow: { label: [378, 54], spot: [312, 160], align: "end" },
    wide: { label: [1420, 150], spot: [1225, 306] },
  },
  {
    key: "cucumber",
    dot: "#86b83b",
    flow: { label: [372, 362], spot: [296, 240], align: "end" },
    wide: { label: [1420, 720], spot: [1300, 520] },
  },
];

const LABEL_SHIFT = { start: "0%", end: "-100%" } as const;
/** Where the line meets a label that hangs from its edge, seen from that edge. */
const LINE_INSET = { start: 46, end: -46 } as const;

function percent([x, y]: Point, box: typeof FLOW_BOX) {
  return [`${((x / box.width) * 100).toFixed(2)}%`, `${((y / box.height) * 100).toFixed(2)}%`];
}

/** The slightly bent line from a spot on the photo to its label. */
function CalloutLine({
  callout: { label, spot, align },
  box,
  className,
  dotSize,
}: {
  callout: Callout;
  box: typeof FLOW_BOX;
  className: string;
  dotSize: number;
}) {
  const [x1, y1] = spot;
  const [x2, y2] = [label[0] + (align ? LINE_INSET[align] : 0), label[1]];
  const bend = 0.14 * Math.sign(x2 - x1 || 1);
  const cx = Math.round((x1 + x2) / 2 + (y2 - y1) * bend);
  const cy = Math.round((y1 + y2) / 2 - (x2 - x1) * bend);
  const d = `M${x1} ${y1}Q${cx} ${cy} ${x2} ${y2}`;
  return (
    <svg
      className={`hm-bm-line ${className}`}
      viewBox={`0 0 ${box.width} ${box.height}`}
      aria-hidden
    >
      <path className="hm-bm-line-edge" d={d} pathLength={1} />
      <path d={d} pathLength={1} />
      <circle className="hm-bm-ring" cx={x1} cy={y1} r={dotSize} />
      <circle className="hm-bm-dot" cx={x1} cy={y1} r={dotSize} />
    </svg>
  );
}

/**
 * The signature bánh mì. On large screens the section holds still while the
 * page scrolls: the photo grows, then each ingredient gets its name. Everywhere
 * else the photo keeps its place and the names pop in around it. See
 * `banh-mi.css` for the two layouts and `banh-mi.ts` for the steps.
 */
export default async function BanhMiScene() {
  const t = await getTranslations("Home.signature");
  const titles = `${t("titleLine1")} ${t("titleLine2")}`;

  return (
    <section className="hm-bm bg-brand-red text-white" data-banh-mi>
      <div className="hm-bm-stage" data-bm-stage>
        <div className="tile-pattern text-white" />
        <div className="hm-ghost hidden md:block" aria-hidden>
          {titles} {titles}
        </div>
        <div className="mx-auto grid w-full max-w-[1280px] items-center lg:grid-cols-2">
          <div className="hm-bm-copy px-5 pt-16 pb-6 md:px-10 lg:py-24 lg:pl-4 lg:pr-14">
            <span
              data-anim="up"
              className="section-label !text-brand-gold mb-4"
            >
              {t("label")}
            </span>
            <h2
              data-anim="words"
              style={{ "--d": 100 } as CSSProperties}
              className="font-serif text-white text-5xl md:text-6xl lg:text-7xl mb-5"
            >
              <SplitWords text={t("titleLine1")} />
              <br />
              <span className="italic text-brand-gold">
                <SplitWords
                  text={t("titleLine2")}
                  start={countWords(t("titleLine1"))}
                />
              </span>
            </h2>
            <p
              data-anim="up"
              style={{ "--d": 300 } as CSSProperties}
              className="text-white/85 text-lg max-w-md mb-8"
            >
              {t("description")}
            </p>
            <div data-anim="up" style={{ "--d": 400 } as CSSProperties}>
              <Link href="/menu" className="btn-white">
                {t("cta")} <ChevronRight size={16} />
              </Link>
            </div>
          </div>

          <div
            data-anim="zoom"
            style={{ "--d": 150 } as CSSProperties}
            className="hm-bm-figure pb-10 lg:py-10 lg:pr-4"
          >
            <div className="hm-bm-box" data-bm-box>
              <div className="hm-bm-photo">
                <AppImage
                  src={PHOTO}
                  alt={t("imageAlt")}
                  fill
                  sizes="(max-width: 640px) 114vw, (max-width: 1023px) 660px, min(96vw, 1500px)"
                  quality={90}
                  className="object-cover object-center"
                />
              </div>
              <h3 id="hm-bm-title" className="hm-bm-title" data-bm-step>
                {t("inside")}
              </h3>
              <ul aria-labelledby="hm-bm-title" className="hm-bm-callouts">
                {INGREDIENTS.map(({ key, dot, flow, wide }) => {
                  const [flowX, flowY] = percent(flow.label, FLOW_BOX);
                  const [wideX, wideY] = percent(wide.label, WIDE_BOX);
                  return (
                    <li
                      key={key}
                      data-bm-step
                      style={
                        {
                          "--dot": dot,
                          "--flow-x": flowX,
                          "--flow-y": flowY,
                          "--flow-shift": flow.align && LABEL_SHIFT[flow.align],
                          "--wide-x": wideX,
                          "--wide-y": wideY,
                        } as CSSProperties
                      }
                    >
                      <CalloutLine
                        callout={flow}
                        box={FLOW_BOX}
                        className="hm-bm-line-flow"
                        dotSize={5}
                      />
                      <CalloutLine
                        callout={wide}
                        box={WIDE_BOX}
                        className="hm-bm-line-wide"
                        dotSize={9}
                      />
                      <span className="hm-bm-label">
                        {t(`ingredients.${key}`)}
                      </span>
                    </li>
                  );
                })}
              </ul>
              {/* For the mouse, once the photo has covered the button above. */}
              <div className="hm-bm-cta" data-bm-step aria-hidden>
                <Link href="/menu" className="btn-white" tabIndex={-1}>
                  {t("cta")} <ChevronRight size={16} />
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
