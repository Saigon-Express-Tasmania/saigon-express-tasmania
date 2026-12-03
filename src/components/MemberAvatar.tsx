"use client";

import AppImage from "@/components/AppImage";
import { resolveAvatarSources } from "@/lib/avatar-url";
import { useMemo, useState, type ReactNode } from "react";

type MemberAvatarProps = {
  /** Raw `user_profiles.avatar_url`: an absolute URL or a bare storage object path. */
  src: string | null | undefined;
  alt: string;
  width: number;
  height: number;
  className?: string;
  /** Element wrapped around the image; left out with it when there is nothing to show. */
  frameClassName?: string;
  /** Shown when there is no avatar or none of its URLs loads. */
  fallback?: ReactNode;
};

/**
 * Member avatar image. Resolves the stored value to a loadable URL, moves on to
 * the next candidate when one fails, and renders `fallback` when none is left.
 */
export default function MemberAvatar({
  src,
  alt,
  width,
  height,
  className,
  frameClassName,
  fallback = null,
}: MemberAvatarProps) {
  const raw = src ?? "";
  const sources = useMemo(() => resolveAvatarSources(raw), [raw]);
  const [failed, setFailed] = useState<{ raw: string; urls: string[] }>({
    raw,
    urls: [],
  });
  const failedUrls = failed.raw === raw ? failed.urls : [];
  const current = sources.find((source) => !failedUrls.includes(source.url));

  if (!current) return <>{fallback}</>;

  const image = (
    <AppImage
      key={current.url}
      src={current.url}
      alt={alt}
      width={width}
      height={height}
      unoptimized={current.unoptimized}
      className={className}
      onError={() => setFailed({ raw, urls: [...failedUrls, current.url] })}
    />
  );

  return frameClassName ? <div className={frameClassName}>{image}</div> : image;
}
