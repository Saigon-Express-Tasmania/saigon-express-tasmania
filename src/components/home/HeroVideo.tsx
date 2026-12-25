"use client";

import AppImage from "@/components/AppImage";
import { useMotionState } from "@/components/home/motion/useMotionState";
import { useEffect, useRef, useState } from "react";

const POSTER = "/images/intro-cover.jpg";
const VIDEO_DELAY_MS = 1500;

const SOURCES = [
  { src: "https://cdn.saigonexpress.com.au/videos/intro-960.mp4", type: "video/mp4" },
] as const;

/**
 * Background video over a still poster. It is downloaded and played only while
 * the page may move (the hero's Pause button) and the hero is on screen.
 */
export default function HeroVideo() {
  const isMoving = useMotionState() === "on";
  const [isOnScreen, setIsOnScreen] = useState(true);
  const [loadVideo, setLoadVideo] = useState(false);
  const [videoReady, setVideoReady] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const shouldPlay = isMoving && isOnScreen;

  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new IntersectionObserver((entries) => {
      setIsOnScreen(entries[entries.length - 1].isIntersecting);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!shouldPlay || loadVideo) return;
    let cancelled = false;

    const startLoading = () => {
      if (!cancelled) setLoadVideo(true);
    };

    const timer = window.setTimeout(() => {
      if ("requestIdleCallback" in window) {
        requestIdleCallback(startLoading, { timeout: 2000 });
      } else {
        startLoading();
      }
    }, VIDEO_DELAY_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [shouldPlay, loadVideo]);

  useEffect(() => {
    // Remote CDN sources: ensure the element starts fetching after mount.
    if (loadVideo) videoRef.current?.load();
  }, [loadVideo]);

  // After the effect above: load() would undo a pause().
  useEffect(() => {
    const video = videoRef.current;
    if (!loadVideo || !video) return;

    if (!shouldPlay) {
      video.pause();
      return;
    }

    const play = () => {
      void video.play().catch(() => {
        // Autoplay can still fail in some browsers; show the frame anyway.
        setVideoReady(true);
      });
    };

    video.addEventListener("canplay", play);
    if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) play();
    return () => video.removeEventListener("canplay", play);
  }, [loadVideo, shouldPlay]);

  return (
    <div ref={boxRef} className="absolute inset-0">
      <AppImage
        src={POSTER}
        alt=""
        fill
        priority
        sizes="100vw"
        aria-hidden
        className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ${
          videoReady ? "opacity-0" : "opacity-100"
        }`}
      />
      {loadVideo ? (
        <video
          ref={videoRef}
          autoPlay
          muted
          loop
          playsInline
          preload="metadata"
          aria-hidden
          onPlaying={() => setVideoReady(true)}
          className={`absolute inset-0 w-full h-full object-cover transition-opacity duration-700 ${
            videoReady ? "opacity-100" : "opacity-0"
          }`}
        >
          {SOURCES.map((source) => (
            <source key={source.src} src={source.src} type={source.type} />
          ))}
        </video>
      ) : null}
    </div>
  );
}
