import { Fragment, type CSSProperties } from "react";

type SplitWordsProps = {
  text: string;
  /** Index of the first word, so several lines can share one stagger. */
  start?: number;
};

/**
 * Wraps each word so it can rise out of a mask (see `home-motion.css`).
 * The text itself is unchanged for search engines and screen readers.
 */
export default function SplitWords({ text, start = 0 }: SplitWordsProps) {
  const words = text.split(/\s+/).filter(Boolean);

  return (
    <>
      {words.map((word, i) => (
        <Fragment key={`${i}-${word}`}>
          <span className="hm-word">
            <span style={{ "--i": start + i } as CSSProperties}>{word}</span>
          </span>
          {i < words.length - 1 ? " " : null}
        </Fragment>
      ))}
    </>
  );
}

/** Number of words in a line, for chaining `start` across lines. */
export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}
