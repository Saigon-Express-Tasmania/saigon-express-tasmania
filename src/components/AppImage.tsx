"use client";

import Image, { type ImageProps } from "next/image";
import { cn } from "@/lib/utils";

type AppImageProps = Omit<ImageProps, "src" | "alt"> & {
  src: string;
  alt: string;
  fill?: boolean;
};

const DEFAULT_SIZES =
  "(max-width: 640px) 100vw, (max-width: 1024px) 50vw, (max-width: 1280px) 33vw, 25vw";

/**
 * Next.js Image wrapper for local assets and remotes allowed in next.config.ts (e.g. Supabase Storage).
 *
 * `priority` marks the one image that is the largest thing at the top of a
 * page (a hero photo): it is preloaded in `<head>` and fetched ahead of other
 * images. Next 16 no longer raises the fetch priority for a preloaded image by
 * itself, so it is set here.
 */
export default function AppImage({
  src,
  alt,
  fill = false,
  className,
  sizes,
  priority,
  width,
  height,
  style,
  ...rest
}: AppImageProps) {
  const loadingProps = priority
    ? ({ preload: true, fetchPriority: "high" } as const)
    : {};

  if (fill) {
    return (
      <Image
        src={src}
        alt={alt}
        fill
        sizes={sizes ?? DEFAULT_SIZES}
        className={cn("object-cover", className)}
        style={style}
        {...loadingProps}
        {...rest}
      />
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      width={width ?? 1200}
      height={height ?? 800}
      sizes={sizes ?? DEFAULT_SIZES}
      className={className}
      style={style}
      {...loadingProps}
      {...rest}
    />
  );
}
