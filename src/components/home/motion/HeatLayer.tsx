export type Heat = "embers" | "steam" | "sizzle" | "shine";

/**
 * Heat over a food photo: sparks from the wok, steam, a spitting hot plate or
 * light running over glazed duck. Lies over the photo it shares a box with.
 * `heat.ts` paints the canvases, `heat.css` does the glow and the shine.
 */
export default function HeatLayer({ kind }: { kind: Heat }) {
  return (
    <span className={`hm-heat hm-heat-${kind}`} aria-hidden>
      {kind === "steam" || kind === "sizzle" ? (
        <canvas data-heat="steam" data-strength={kind === "sizzle" ? 1.9 : 1} />
      ) : null}
      {kind === "embers" || kind === "sizzle" ? (
        <canvas data-heat={kind} />
      ) : null}
    </span>
  );
}
