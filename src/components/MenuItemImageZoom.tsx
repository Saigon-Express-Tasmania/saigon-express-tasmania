"use client";

import Image from "next/image";
import { lazy, Suspense, useState } from "react";
import { useTranslations } from "next-intl";
import "react-inner-image-zoom/lib/styles.min.css";

const InnerImageZoom = lazy(() => import("react-inner-image-zoom"));

const DEFAULT_IMG = "/manus-storage/banh-mi-1_9ba4dcf0.jpg";

/** The image column is ~55% of a 1200px container on desktop, full width below. */
const IMAGE_SIZES = "(max-width: 1024px) 100vw, 660px";

type MenuItemImageZoomProps = {
  /** Display image (typically lg or mid-size). */
  src: string;
  /** Zoom source (typically largest variant). Defaults to `src`. */
  zoomSrc?: string;
  alt: string;
  className?: string;
};

type ZoomableImageProps = {
  displaySrc: string;
  magnifySrc: string;
  alt: string;
};

/**
 * The product photo is rendered by `next/image` so it is in the server HTML
 * (it is the page's largest element). Once it has loaded, the hover-zoom layer
 * mounts on top, reusing the exact file the browser already fetched.
 */
function ZoomableImage({ displaySrc, magnifySrc, alt }: ZoomableImageProps) {
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  return (
    <>
      <Image
        src={displaySrc}
        alt={alt}
        fill
        priority
        fetchPriority="high"
        sizes={IMAGE_SIZES}
        className="object-cover object-center"
        onLoad={(event) => setLoadedSrc(event.currentTarget.currentSrc)}
      />
      {loadedSrc ? (
        <div className="absolute inset-0">
          <Suspense fallback={null}>
            <InnerImageZoom
              key={magnifySrc}
              src={loadedSrc}
              zoomSrc={magnifySrc}
              zoomType="hover"
              zoomPreload
              moveType="pan"
              hideHint
              className="menu-item-image-zoom__figure"
              imgAttributes={{
                alt: "",
                className: "menu-item-image-zoom__img",
              }}
            />
          </Suspense>
        </div>
      ) : null}
    </>
  );
}

export default function MenuItemImageZoom({
  src,
  zoomSrc,
  alt,
  className,
}: MenuItemImageZoomProps) {
  const t = useTranslations("MenuItem");

  const displaySrc = src?.trim() || DEFAULT_IMG;
  const magnifySrc = zoomSrc?.trim() || displaySrc;

  return (
    <div
      className={`menu-item-image-zoom relative w-full overflow-hidden rounded-3xl border border-brand-dark/10 bg-white aspect-[4/3] shadow-sm ${className ?? ""}`}
    >
      <div className="absolute inset-0">
        {/* Keyed so the zoom layer resets when a gallery thumbnail is picked. */}
        <ZoomableImage
          key={displaySrc}
          displaySrc={displaySrc}
          magnifySrc={magnifySrc}
          alt={alt}
        />
      </div>
      <p className="pointer-events-none absolute bottom-3 left-3 z-20 rounded bg-black/60 px-2.5 py-1 text-[11px] text-white">
        {t("magnifierHint")}
      </p>
    </div>
  );
}
