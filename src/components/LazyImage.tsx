"use client";

import AppImage from "@/components/AppImage";
import { cn } from "@/lib/utils";
import { useEffect, useRef, useState } from "react";

interface LazyImageProps {
  src: string;
  alt: string;
  className?: string;
  skeletonClassName?: string;
  /** Aspect ratio wrapper class, e.g. "aspect-[4/3]" */
  wrapperClassName?: string;
  /** Above-the-fold image: loaded with high priority instead of lazily. */
  eager?: boolean;
  sizes?: string;
  /** Unmount the image again after it leaves the viewport to reduce memory usage. */
  unmountWhenHidden?: boolean;
}

/**
 * Image with a skeleton placeholder.
 *
 * The `<img>` is part of the server-rendered HTML and uses the browser's
 * native lazy loading, so it is visible to crawlers and starts loading before
 * hydration. It is never hidden while waiting for JavaScript.
 */
export default function LazyImage({
  src,
  alt,
  className = "",
  skeletonClassName = "",
  wrapperClassName = "",
  eager = false,
  sizes,
  unmountWhenHidden = false,
}: LazyImageProps) {
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);
  const [offscreen, setOffscreen] = useState(false);
  const [currentSrc, setCurrentSrc] = useState(src);
  const ref = useRef<HTMLDivElement>(null);

  // Reset load state when the source changes (state derived from props).
  if (currentSrc !== src) {
    setCurrentSrc(src);
    setLoaded(false);
    setError(false);
  }

  useEffect(() => {
    if (!unmountWhenHidden || eager) return;
    const el = ref.current;
    if (!el) return;

    const observer = new IntersectionObserver(
      ([entry]) => setOffscreen(!entry.isIntersecting),
      { rootMargin: "200px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [eager, unmountWhenHidden]);

  const showImage = !error && !(unmountWhenHidden && offscreen);

  return (
    <div
      ref={ref}
      className={cn(
        "relative block size-full min-h-0 overflow-hidden bg-gray-100",
        wrapperClassName,
      )}
    >
      {!loaded && !error && (
        <div
          className={cn(
            "absolute inset-0 z-0 bg-gradient-to-r from-gray-200 via-gray-100 to-gray-200 animate-[shimmer_1.4s_infinite]",
            skeletonClassName,
          )}
        />
      )}

      {showImage && (
        <AppImage
          src={src}
          alt={alt}
          fill
          priority={eager}
          loading={eager ? undefined : "lazy"}
          sizes={sizes}
          onLoad={() => setLoaded(true)}
          onError={() => setError(true)}
          className={cn("relative z-[1] object-cover", className)}
        />
      )}

      {error && (
        <div className="absolute inset-0 z-[1] flex items-center justify-center bg-gray-100">
          <span className="text-gray-400 text-xs">No image</span>
        </div>
      )}
    </div>
  );
}
