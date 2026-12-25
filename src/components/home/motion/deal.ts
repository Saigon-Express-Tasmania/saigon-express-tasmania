/** Fixed tilts, so the pile looks careless but the same on every visit. */
const TILTS_DEG = [-7, 5, -3, 8, -5, 3, -9, 6];
const FIRST_DELAY_MS = 180;
const STEP_MS = 85;

/**
 * Tiles that are dealt out from a pile. Works out, for each tile of a
 * `[data-deal]` grid, how far it is from the middle of its own row; the
 * stylesheet keeps it there until the row scrolls into view. The outer tiles
 * lie on top of the pile and leave first.
 */
export function startDeal(root: HTMLElement): () => void {
  const grids = [...root.querySelectorAll<HTMLElement>("[data-deal]")];

  const stack = (grid: HTMLElement) => {
    const tiles = [...grid.children] as HTMLElement[];
    const rows = new Map<number, HTMLElement[]>();
    for (const tile of tiles) {
      rows.set(tile.offsetTop, [...(rows.get(tile.offsetTop) ?? []), tile]);
    }
    const middle = grid.offsetLeft + grid.offsetWidth / 2;

    for (const row of rows.values()) {
      const distance = (tile: HTMLElement) =>
        middle - (tile.offsetLeft + tile.offsetWidth / 2);
      [...row]
        .sort((a, b) => Math.abs(distance(b)) - Math.abs(distance(a)))
        .forEach((tile, i) => {
          tile.style.setProperty("--from-x", `${distance(tile).toFixed(1)}px`);
          const tilt = TILTS_DEG[tiles.indexOf(tile) % TILTS_DEG.length];
          tile.style.setProperty("--from-r", `${tilt}deg`);
          tile.style.setProperty("--d", String(FIRST_DELAY_MS + i * STEP_MS));
          tile.style.zIndex = String(row.length - i);
        });
    }
  };

  const resize = new ResizeObserver((entries) => {
    for (const entry of entries) stack(entry.target as HTMLElement);
  });
  grids.forEach((grid) => {
    stack(grid);
    resize.observe(grid);
  });

  return () => resize.disconnect();
}
