import React, { useEffect, useRef } from "react";

// Bars and beat grid only change with the track or the canvas size, so they
// live in an offscreen layer; each playhead tick is one drawImage plus a line.
function renderWaveLayer(w, h, peaks, beats, duration) {
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  const ctx = layer.getContext("2d");
  const bw = w / peaks.length;
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, "rgba(0, 240, 255, 0.75)");
  grad.addColorStop(0.5, "rgba(120, 90, 255, 0.55)");
  grad.addColorStop(1, "rgba(255, 45, 149, 0.7)");
  ctx.fillStyle = grad;
  for (let i = 0; i < peaks.length; i++) {
    const bh = peaks[i] * h * 0.9;
    ctx.fillRect(i * bw, (h - bh) / 2, bw * 0.8, bh);
  }
  if (beats?.length && duration) {
    ctx.fillStyle = "rgba(255, 45, 149, 0.22)";
    for (const b of beats) ctx.fillRect((b / duration) * w, 0, 1.5, h);
  }
  return layer;
}

export default function Waveform({ peaks, position, duration, beats, onSeek }) {
  const ref = useRef(null);
  const cache = useRef(null);
  useEffect(() => {
    const c = ref.current;
    if (!c || !peaks?.length) return;
    const ctx = c.getContext("2d");
    const w = c.clientWidth * 2;
    const h = c.clientHeight * 2;
    if (!w || !h) return;
    // Assigning width/height reallocates and clears the backing store, so
    // only do it when the size actually changed.
    if (c.width !== w) c.width = w;
    if (c.height !== h) c.height = h;
    const k = cache.current;
    if (!k || k.peaks !== peaks || k.beats !== beats || k.duration !== duration || k.w !== w || k.h !== h) {
      cache.current = { peaks, beats, duration, w, h, layer: renderWaveLayer(w, h, peaks, beats, duration) };
    }
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(cache.current.layer, 0, 0);
    if (duration) {
      const x = (position / duration) * w;
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x - 1, 0, 2.5, h);
      ctx.fillStyle = "rgba(255, 45, 149, 0.8)";
      ctx.fillRect(x + 1.5, 0, 3, h);
    }
  }, [peaks, position, duration, beats]);
  return (
    <canvas
      ref={ref}
      className="waveform"
      onClick={(e) => {
        const r = e.currentTarget.getBoundingClientRect();
        onSeek(((e.clientX - r.left) / r.width) * duration);
      }}
    />
  );
}
