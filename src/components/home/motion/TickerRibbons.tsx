type TickerProps = {
  items: string[];
};

function TickerItems({ items, isCopy }: TickerProps & { isCopy?: boolean }) {
  return (
    // The copies only make the loop seamless: screen readers get one list.
    <span className="hm-ticker-set" aria-hidden={isCopy || undefined}>
      {items.map((item) => (
        <span key={item} className="hm-ticker-item">
          {item}
          <span className="hm-star" aria-hidden>
            ✦
          </span>
        </span>
      ))}
    </span>
  );
}

/**
 * Two ribbons of dishes over the edge between the hero and the next section,
 * running opposite ways. `ticker.ts` makes them hurry and lean while
 * the page scrolls. The third set of dishes is for large screens only.
 */
export default function TickerRibbons({ items }: TickerProps) {
  return (
    <div className="hm-ticker" data-ticker>
      <div className="hm-ticker-ribbon hm-ticker-back" aria-hidden>
        <div className="hm-ticker-track">
          <TickerItems items={[...items].reverse()} isCopy />
          <TickerItems items={[...items].reverse()} isCopy />
          <TickerItems items={[...items].reverse()} isCopy />
        </div>
      </div>
      <div className="hm-ticker-ribbon hm-ticker-front">
        <div className="hm-ticker-track">
          <TickerItems items={items} />
          <TickerItems items={items} isCopy />
          <TickerItems items={items} isCopy />
        </div>
      </div>
    </div>
  );
}
