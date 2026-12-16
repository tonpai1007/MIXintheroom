import React, { useEffect, useRef } from "react";

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// Bass sits at the back and tallest, hats at the front and shortest, so each
// column reads as "how loud, and made of what" - the way DJ decks draw it.
const BANDS = [
  { key: "low", scale: 1, color: "rgb(255, 45, 149)" },
  { key: "mid", scale: 0.72, color: "rgb(132, 104, 255)" },
  { key: "high", scale: 0.45, color: "rgb(120, 245, 255)" },
];

// Accept the band object from the API, or a bare array of heights.
const toBands = (peaks) => {
  if (Array.isArray(peaks)) return peaks.length ? [{ values: peaks, scale: 1, color: BANDS[1].color }] : [];
  if (!peaks?.amp?.length) return [];
  return BANDS.filter((b) => peaks[b.key]?.length).map((b) => ({ ...b, values: peaks[b.key] }));
};

// The loudest point that falls inside one drawn column, so narrow canvases
// don't skip over transients.
const columnValue = (values, col, cols) => {
  const from = Math.floor((col / cols) * values.length);
  const to = Math.max(from + 1, Math.floor(((col + 1) / cols) * values.length));
  let v = 0;
  for (let i = from; i < to && i < values.length; i++) if (values[i] > v) v = values[i];
  return v;
};

function renderStatic(w, h, dpr, bands, beats, duration) {
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  const ctx = layer.getContext("2d");
  const step = Math.max(1, Math.round(dpr)); // one CSS pixel per column
  const cols = Math.floor(w / step);
  const mid = h / 2;
  for (const band of bands) {
    ctx.fillStyle = band.color;
    for (let c = 0; c < cols; c++) {
      const half = Math.max(0.5, columnValue(band.values, c, cols) * band.scale * mid * 0.94);
      ctx.fillRect(c * step, mid - half, step, half * 2);
    }
  }
  if (beats?.length && duration) {
    // A whole track has hundreds of beats; drawn one per pixel or two they
    // turn into grey haze. Thin to bars, then to phrases, until lines have room.
    const spacing = (w / beats.length) / dpr;
    const every = spacing >= 8 ? 1 : spacing * 4 >= 8 ? 4 : 16;
    ctx.fillStyle = "rgba(255, 255, 255, 0.22)";
    for (let i = 0; i < beats.length; i += every) {
      ctx.fillRect(Math.round((beats[i] / duration) * w), 0, Math.max(1, Math.round(dpr / 2)), h);
    }
  }
  return layer;
}

export default function Waveform({ peaks, position, duration, beats, onSeek, label = "Track position", disabled = false }) {
  const ref = useRef(null);
  const cache = useRef(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (!w || !h) return;
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, w, h);
    const bands = toBands(peaks);
    if (!bands.length) return;
    // The bars only change with the track or the canvas size; the playhead
    // moves many times a second, so keep the bars in an offscreen layer.
    const k = cache.current;
    if (!k || k.peaks !== peaks || k.beats !== beats || k.duration !== duration || k.w !== w || k.h !== h) {
      cache.current = { peaks, beats, duration, w, h, layer: renderStatic(w, h, dpr, bands, beats, duration) };
    }
    ctx.drawImage(cache.current.layer, 0, 0);
    if (duration) {
      const x = Math.max(0, Math.min(w, (position / duration) * w));
      ctx.fillStyle = "rgba(3, 4, 10, 0.62)"; // dim what has already played
      ctx.fillRect(0, 0, x, h);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x - dpr, 0, dpr * 2, h);
    }
  }, [peaks, position, duration, beats]);
  return (
    <canvas
      ref={ref}
      className="waveform"
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(position)}
      aria-valuetext={`${clock(position)} of ${clock(duration)}`}
      onClick={(e) => {
        if (disabled) return;
        const r = e.currentTarget.getBoundingClientRect();
        onSeek(((e.clientX - r.left) / r.width) * duration);
      }}
      onKeyDown={(e) => {
        if (disabled) return;
        const step = e.shiftKey ? 30 : 5;
        let target = null;
        if (e.key === "ArrowRight" || e.key === "ArrowUp") target = position + step;
        else if (e.key === "ArrowLeft" || e.key === "ArrowDown") target = position - step;
        else if (e.key === "Home") target = 0;
        if (target == null) return;
        e.preventDefault();
        onSeek(Math.max(0, Math.min(duration, target)));
      }}
    />
  );
}
