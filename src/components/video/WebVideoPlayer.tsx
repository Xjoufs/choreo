/**
 * T-047F — Web 端原生 HTMLVideoElement 播放器
 *
 * 使用原生 <video> 元素替代 expo-av Video，
 * 解决 expo-av resizeMode 在 Web 不生效导致视频被裁切的问题。
 *
 * 样式：objectFit: contain，禁止裁切。
 * 功能：play/pause/seek/rate/timeupdate/ended。
 */

import { useEffect, useRef } from "react";

interface WebVideoPlayerProps {
  uri?: string | null;
  isPlaying: boolean;
  playbackSpeed: number;
  currentTime: number;
  onTimeUpdate: (time: number) => void;
  onEnd: () => void;
  onSeek: (time: number) => void;
  volume?: number;
  isMuted?: boolean;
}

export default function WebVideoPlayer({
  uri,
  isPlaying,
  playbackSpeed,
  currentTime,
  onTimeUpdate,
  onEnd,
  onSeek,
  volume,
  isMuted,
}: WebVideoPlayerProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // T-047B: Prevent post-end seek loop
  const didEndRef = useRef(false);
  const internalTimeRef = useRef(0);
  const lastSeekRef = useRef<number>(0);

  /* ── Create & mount HTMLVideoElement ──────────────── */

  useEffect(() => {
    if (!uri) return;

    const video = document.createElement("video");
    video.src = uri;
    video.playsInline = true;
    video.preload = "auto";
    video.style.width = "100%";
    video.style.height = "100%";
    video.style.objectFit = "contain";
    video.style.backgroundColor = "#000";
    video.style.display = "block";

    video.onloadedmetadata = () => {
      internalTimeRef.current = 0;
      didEndRef.current = false;
    };

    video.ontimeupdate = () => {
      const t = video.currentTime;
      internalTimeRef.current = t;
      onTimeUpdate(t);
    };

    video.onended = () => {
      didEndRef.current = true;
      onEnd();
    };

    video.onerror = () => {
      // Silently handle load error — component stays visible
    };

    videoRef.current = video;

    if (containerRef.current) {
      // Clear any previous children
      containerRef.current.innerHTML = "";
      containerRef.current.appendChild(video);
    }

    return () => {
      video.pause();
      video.removeAttribute("src");
      video.load();
      videoRef.current = null;
    };
  }, [uri]);

  /* ── Play / pause ────────────────────────────────── */

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;

    if (isPlaying) {
      // Reset end flag when resuming
      didEndRef.current = false;
      v.play().catch(() => {
        // Autoplay may be blocked by browser policy — silently handled
      });
    } else {
      v.pause();
    }
  }, [isPlaying]);

  /* ── Seek (external currentTime → video) ─────────── */

  useEffect(() => {
    const v = videoRef.current;
    if (!v || didEndRef.current) return;

    // Only seek if external currentTime differs from internal by > 0.8s
    // This prevents fighting the player on every time update
    const diff = Math.abs(currentTime - internalTimeRef.current);
    if (diff > 0.8) {
      // T-047C: Allow seek beyond duration to handle edge cases
      v.currentTime = currentTime;
      lastSeekRef.current = currentTime;
    }
  }, [currentTime]);

  /* ── Volume & Muted ───────────────────────────────── */

  useEffect(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = isMuted ?? false;
    v.volume = Math.max(0, Math.min(1, volume ?? 1));
  }, [isMuted, volume]);

  /* ── Playback speed ──────────────────────────────── */

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackSpeed;
    }
  }, [playbackSpeed]);

  return (
    <div
      ref={containerRef}
      style={{
        width: "100%",
        height: "100%",
        overflow: "hidden",
        backgroundColor: "#000",
      }}
    />
  );
}
