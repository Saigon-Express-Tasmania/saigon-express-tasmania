import type { MouseEvent } from "react";

/**
 * Click handler for a real `<a href>` whose plain left-click should run an
 * in-page action (soft navigation) instead of a full page load. Modified
 * clicks (new tab/window) and crawlers still use the href.
 */
export function softLinkClick(action: () => void) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    action();
  };
}
