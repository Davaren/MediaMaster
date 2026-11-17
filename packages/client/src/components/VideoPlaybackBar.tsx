import { useEffect, useRef, useState, type RefObject } from "react";

type Props = {
  videoRef: RefObject<HTMLVideoElement | null>;
  /** Rebind listeners when the media element / source changes. */
  mediaKey: string;
  showRate?: boolean;
  rates?: number[];
  onRateChange?: (rate: number) => void;
};

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function VideoPlaybackBar({
  videoRef,
  mediaKey,
  showRate = true,
  rates = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2],
  onRateChange,
}: Props) {
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState(0);
  const [muted, setMuted] = useState(false);
  const [rate, setRate] = useState(1);
  const scrubbing = useRef(false);

  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;

    const sync = () => {
      if (!scrubbing.current) setCurrent(el.currentTime || 0);
      setDuration(Number.isFinite(el.duration) ? el.duration : 0);
      setPlaying(!el.paused && !el.ended);
      setMuted(el.muted || el.volume === 0);
      setRate(el.playbackRate || 1);
    };

    const events = [
      "timeupdate",
      "play",
      "pause",
      "ended",
      "loadedmetadata",
      "durationchange",
      "volumechange",
      "ratechange",
      "seeking",
      "seeked",
    ] as const;
    for (const ev of events) el.addEventListener(ev, sync);
    sync();
    return () => {
      for (const ev of events) el.removeEventListener(ev, sync);
    };
  }, [videoRef, mediaKey]);

  function togglePlay() {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused || el.ended) void el.play().catch(() => undefined);
    else el.pause();
  }

  function toggleMute() {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    setMuted(el.muted);
  }

  function seekTo(next: number) {
    const el = videoRef.current;
    if (!el || !Number.isFinite(next)) return;
    const max = Number.isFinite(el.duration) ? el.duration : next;
    el.currentTime = Math.max(0, Math.min(max, next));
    setCurrent(el.currentTime);
  }

  function changeRate(next: number) {
    const el = videoRef.current;
    if (el) el.playbackRate = next;
    setRate(next);
    onRateChange?.(next);
  }

  const max = duration > 0 ? duration : 0;

  return (
    <div
      className="viewer-video-controls"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <button
        type="button"
        className="btn viewer-video-btn"
        aria-label={playing ? "Pause" : "Play"}
        onClick={togglePlay}
      >
        {playing ? "Pause" : "Play"}
      </button>
      <span className="viewer-video-time" aria-hidden={!duration}>
        {formatClock(current)}
        <span className="muted"> / {formatClock(duration)}</span>
      </span>
      <input
        type="range"
        className="viewer-video-scrubber"
        aria-label="Seek"
        min={0}
        max={max || 0}
        step={0.05}
        value={Math.min(current, max || 0)}
        disabled={!max}
        onPointerDown={() => {
          scrubbing.current = true;
        }}
        onPointerUp={() => {
          scrubbing.current = false;
        }}
        onPointerCancel={() => {
          scrubbing.current = false;
        }}
        onBlur={() => {
          scrubbing.current = false;
        }}
        onChange={(e) => {
          const next = Number(e.target.value);
          scrubbing.current = true;
          setCurrent(next);
          seekTo(next);
        }}
      />
      <button
        type="button"
        className="btn viewer-video-btn"
        aria-label={muted ? "Unmute" : "Mute"}
        aria-pressed={muted}
        onClick={toggleMute}
      >
        {muted ? "Unmute" : "Mute"}
      </button>
      {showRate ? (
        <select
          className="viewer-video-rate"
          aria-label="Playback speed"
          value={rate}
          onChange={(e) => changeRate(Number(e.target.value))}
        >
          {rates.map((r) => (
            <option key={r} value={r}>
              {r}x
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}
