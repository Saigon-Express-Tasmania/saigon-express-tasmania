"use client";

import { startReviewStrip } from "@/components/home/motion/review-strip";
import { useMotionState } from "@/components/home/motion/useMotionState";
import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { FeaturedReview } from "@/types";
import { useTranslations } from "next-intl";

// ─── Shared icons ─────────────────────────────────────────────────────────────
const STAR_ID = "review-star";
const GOOGLE_ID = "review-google";

/**
 * The star and the Google "G" are drawn once here and reused with `<use>`.
 * Every card shows five stars and a badge: inlining the paths in each card
 * made this one section a third of the home page's HTML.
 */
function ReviewIconSprite() {
  return (
    <svg aria-hidden="true" className="absolute h-0 w-0 overflow-hidden">
      <symbol id={STAR_ID} viewBox="0 0 20 20">
        <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
      </symbol>
      <symbol id={GOOGLE_ID} viewBox="0 0 24 24">
        <path
          fill="#4285F4"
          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
        />
        <path
          fill="#34A853"
          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
        />
        <path
          fill="#FBBC05"
          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
        />
        <path
          fill="#EA4335"
          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
        />
      </symbol>
    </svg>
  );
}

function GoogleIcon({
  className,
  label,
}: {
  className: string;
  label?: string;
}) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <use href={`#${GOOGLE_ID}`} />
    </svg>
  );
}

// ─── Star Rating ──────────────────────────────────────────────────────────────
const MAX_STARS = 5;

function StarRating({
  rating,
  max = MAX_STARS,
  isDecorative = false,
}: {
  rating: number;
  max?: number;
  isDecorative?: boolean;
}) {
  return (
    <svg
      viewBox={`0 0 ${max * 18 - 2} 16`}
      className="h-4 w-auto"
      {...(isDecorative
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": `${rating} out of ${max} stars` })}
    >
      {Array.from({ length: max }).map((_, i) => (
        <use
          key={i}
          href={`#${STAR_ID}`}
          x={i * 18}
          width={16}
          height={16}
          fill={i < rating ? "currentColor" : "none"}
          stroke="currentColor"
          strokeWidth={i < rating ? 0 : 1.5}
          className={i < rating ? "text-brand-amber" : "text-brand-dark/25"}
        />
      ))}
    </svg>
  );
}

// ─── Average rating ───────────────────────────────────────────────────────────
const COUNT_DELAY_MS = 450;
const COUNT_MS = 1400;

/** The average, with the stars filling up as the number climbs to it. */
function AverageRating({ average }: { average: number }) {
  const isMoving = useMotionState() === "on";
  const ref = useRef<HTMLSpanElement>(null);
  const [counted, setCounted] = useState(average);
  const shown = isMoving ? counted : average;

  useEffect(() => {
    const el = ref.current;
    if (!el || !isMoving) return;
    let frame = 0;
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      const start = performance.now() + COUNT_DELAY_MS;
      const step = (now: number) => {
        const t = Math.min(1, Math.max(0, (now - start) / COUNT_MS));
        setCounted(average * (1 - (1 - t) ** 3));
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [isMoving, average]);

  return (
    <span
      ref={ref}
      role="img"
      aria-label={`${average.toFixed(1)} out of ${MAX_STARS} stars`}
      className="inline-flex items-center gap-3"
    >
      <span className="relative">
        <StarRating rating={0} isDecorative />
        <span
          className="absolute inset-0"
          style={{
            clipPath: `inset(0 ${(100 - (shown / MAX_STARS) * 100).toFixed(2)}% 0 0)`,
          }}
        >
          <StarRating rating={MAX_STARS} isDecorative />
        </span>
      </span>
      <span className="text-brand-dark font-bold text-lg tabular-nums">
        {shown.toFixed(1)}
      </span>
    </span>
  );
}

// ─── Avatar ───────────────────────────────────────────────────────────────────
const AVATAR_COLORS = [
  "bg-red-700",
  "bg-amber-700",
  "bg-emerald-700",
  "bg-sky-700",
  "bg-violet-700",
  "bg-rose-700",
  "bg-teal-700",
  "bg-orange-700",
];

function ReviewerAvatar({
  name,
  pictureUrl,
}: {
  name: string;
  pictureUrl?: string | null;
}) {
  const [imageFailed, setImageFailed] = useState(false);
  const initials = name
    .split(" ")
    .slice(0, 2)
    .map((w) => w[0])
    .join("")
    .toUpperCase();
  const colorIdx =
    name.split("").reduce((acc, c) => acc + c.charCodeAt(0), 0) %
    AVATAR_COLORS.length;

  if (pictureUrl && !imageFailed) {
    return (
      <img
        src={pictureUrl}
        alt={name}
        width={40}
        height={40}
        loading="lazy"
        decoding="async"
        // The strip is dragged by hand: don't pick up the picture instead.
        draggable={false}
        className="w-10 h-10 rounded-full object-cover flex-shrink-0 bg-brand-sand"
        onError={() => setImageFailed(true)}
      />
    );
  }

  return (
    <div
      className={`w-10 h-10 rounded-full flex items-center justify-center text-white text-sm font-bold flex-shrink-0 ${AVATAR_COLORS[colorIdx]}`}
    >
      {initials}
    </div>
  );
}

// ─── Review Card ──────────────────────────────────────────────────────────────
interface ReviewCardProps {
  reviewerName: string;
  reviewerPicture?: string | null;
  rating: number;
  reviewText: string;
  location: string | null;
}

function ReviewCard({
  reviewerName,
  reviewerPicture,
  rating,
  reviewText,
  location,
}: ReviewCardProps) {
  return (
    <div className="flex-shrink-0 w-80 bg-white border border-brand-dark/8 rounded-3xl p-6 flex flex-col gap-4 mx-3 my-2 select-none shadow-[0_16px_34px_-22px_rgba(74,22,56,0.4)]">
      {/* Top row: avatar + name + location */}
      <div className="flex items-center gap-3">
        <ReviewerAvatar name={reviewerName} pictureUrl={reviewerPicture} />
        <div className="min-w-0">
          <p className="text-brand-dark font-bold text-sm leading-tight truncate">
            {reviewerName}
          </p>
          {location && (
            <p className="text-brand-dark/70 text-xs mt-0.5 truncate">{location}</p>
          )}
        </div>
        {/* Google G badge */}
        <GoogleIcon
          className="ml-auto h-5 w-5 flex-shrink-0"
          label="Google Review"
        />
      </div>

      {/* Star rating */}
      <StarRating rating={rating} />

      {/* Review text */}
      <p className="text-brand-dark/75 text-sm leading-relaxed line-clamp-4 flex-1">
        &ldquo;{reviewText}&rdquo;
      </p>
    </div>
  );
}

// ─── Reviews Section ──────────────────────────────────────────────────────────
type ReviewsSectionProps = {
  reviews: FeaturedReview[];
};

export default function ReviewsSection({ reviews }: ReviewsSectionProps) {
  const t = useTranslations("ReviewCard");

  const sectionRef = useRef<HTMLElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  // Paused, the strip is a plain row to scroll by hand.
  const isMoving = useMotionState() === "on";
  // The server sends each review once. The second copy that makes the strip
  // loop is added in the browser, and only once the strip is about to scroll
  // into view: it sits at the bottom of the page, and building it while the
  // page loads kept the browser busy for nothing.
  const [isNearViewport, setIsNearViewport] = useState(false);
  const isLooping = isMoving && isNearViewport && reviews.length > 0;

  useEffect(() => {
    const section = sectionRef.current;
    if (!section || isNearViewport) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setIsNearViewport(true);
      },
      { rootMargin: "600px 0px" },
    );
    observer.observe(section);
    return () => observer.disconnect();
  }, [isNearViewport]);

  useEffect(() => {
    if (!isLooping || !viewportRef.current || !trackRef.current) return;
    return startReviewStrip(viewportRef.current, trackRef.current);
  }, [isLooping, reviews.length]);

  const average =
    reviews.length > 0
      ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length
      : MAX_STARS;

  const renderCards = (copy: "first" | "repeat") =>
    reviews.map((review) => (
      <ReviewCard
        key={`${copy}-${review.id}`}
        reviewerName={review.reviewerName}
        reviewerPicture={review.reviewerPicture}
        rating={review.rating}
        reviewText={review.reviewText}
        location={review.location ?? null}
      />
    ));

  return (
    <section
      ref={sectionRef}
      className="relative py-20 lg:py-24 bg-brand-blush overflow-hidden"
    >
      <ReviewIconSprite />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mb-12 text-center">
        {/* Eyebrow */}
        <p data-anim="up" className="section-label mb-4">
          What Our Customers Say
        </p>

        {/* Heading */}
        <h2
          data-anim="up"
          style={{ "--d": 100 } as CSSProperties}
          className="font-serif text-4xl md:text-5xl lg:text-6xl text-brand-dark leading-tight mb-4"
        >
          Loved Across <em className="italic text-brand-red">Tasmania</em>
        </h2>

        {/* Aggregate rating */}
        <div
          data-anim="pop"
          style={{ "--d": 300 } as CSSProperties}
          className="inline-flex items-center justify-center gap-3 mt-4 rounded-full bg-white px-5 py-2.5 shadow-sm border border-brand-dark/8"
        >
          <AverageRating average={average} />
          <span className="text-brand-dark/70 text-sm">
            · {reviews.length} verified reviews
          </span>
        </div>
      </div>

      {/* Scrolling carousel */}
      {reviews.length > 0 ? (
        <div className="relative">
          {/* Left fade */}
          <div className="absolute left-0 top-0 bottom-0 w-6 sm:w-24 bg-gradient-to-r from-brand-blush to-transparent z-10 pointer-events-none" />
          {/* Right fade */}
          <div className="absolute right-0 top-0 bottom-0 w-6 sm:w-24 bg-gradient-to-l from-brand-blush to-transparent z-10 pointer-events-none" />

          <div
            ref={viewportRef}
            data-looping={isLooping || undefined}
            className="hm-reviews"
          >
            <div
              ref={trackRef}
              className="flex will-change-transform"
              style={{ width: "max-content" }}
            >
              {renderCards("first")}
              {isLooping ? (
                // Decoration: the same reviews again, so screen readers skip it.
                <div className="flex" aria-hidden="true">
                  {renderCards("repeat")}
                </div>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}

      {/* Trust badge */}
      <div className="flex items-center justify-center gap-2 mt-10 text-brand-dark/70 text-xs">
        <GoogleIcon className="w-4 h-4" />
        <span>{t("powered")}</span>
      </div>
    </section>
  );
}
