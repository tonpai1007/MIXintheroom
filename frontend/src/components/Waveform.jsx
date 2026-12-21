import React, { useEffect, useMemo, useRef, useState } from "react";
import { SECTION_COLORS, sectionAt } from "../sections.js";

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

const SECTION_SHORT = {
  intro: "INTRO",
  build: "BUILD",
  drop: "DROP",
  breakdown: "BRK",
  groove: "GRV",
  outro: "OUTRO",
};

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

// The song's parts behind the bars: a faint wash and a solid strip along the
// bottom; inline section pill labels are rendered above the canvas.
function drawSections(ctx, w, h, dpr, sections, duration) {
  const strip = Math.round(3 * dpr);
  for (const s of sections) {
    const x0 = Math.round((s.start / duration) * w);
    const x1 = Math.round((s.end / duration) * w);
    if (x1 <= x0) continue;
    const color = SECTION_COLORS[s.label] || SECTION_COLORS.groove;
    ctx.globalAlpha = 0.1;
    ctx.fillStyle = color;
    ctx.fillRect(x0, 0, x1 - x0, h);
    ctx.globalAlpha = 0.9;
    ctx.fillRect(x0, h - strip, Math.max(1, x1 - x0 - dpr), strip);
  }
  ctx.globalAlpha = 1;
}

// Suggested moments from the other deck (mix hints): a dashed line and a tag.
function drawMarks(ctx, w, h, dpr, marks, duration) {
  ctx.font = `700 ${Math.round(9 * dpr)}px ui-monospace, monospace`;
  ctx.textBaseline = "bottom";
  for (const m of marks) {
    const x = Math.round((m.at / duration) * w);
    ctx.fillStyle = m.color || "#ffffff";
    for (let y = 0; y < h; y += 6 * dpr) ctx.fillRect(x, y, Math.max(1, dpr), 3 * dpr);
    const text = m.tag;
    const tw = ctx.measureText(text).width + 6 * dpr;
    const tx = Math.min(w - tw, x + 2 * dpr);
    ctx.fillRect(tx, h - 16 * dpr, tw, 12 * dpr);
    ctx.fillStyle = "#05060d";
    ctx.fillText(text, tx + 3 * dpr, h - 5 * dpr);
  }
}

function renderStatic(w, h, dpr, bands, beats, duration, sections, marks) {
  const layer = document.createElement("canvas");
  layer.width = w;
  layer.height = h;
  const ctx = layer.getContext("2d");
  if (sections?.length && duration) drawSections(ctx, w, h, dpr, sections, duration);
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
  if (marks?.length && duration) drawMarks(ctx, w, h, dpr, marks, duration);
  return layer;
}

function computeSectionPills(sections, duration) {
  if (!sections?.length || !duration) return [];
  const pills = [];
  let lastPct = -Infinity;
  const minGapPct = 13;
  for (const s of sections) {
    const startPct = Math.max(0, Math.min(100, (s.start / duration) * 100));
    const widthPct = ((s.end - s.start) / duration) * 100;
    if (widthPct < 3.5 || startPct > 91) continue;
    if (startPct - lastPct < minGapPct) continue;
    const short = SECTION_SHORT[s.label] || s.label.toUpperCase();
    pills.push({
      key: `${s.label}-${s.start.toFixed(2)}`,
      label: short,
      part: s.label,
      leftPct: startPct,
      color: SECTION_COLORS[s.label] || SECTION_COLORS.groove,
    });
    lastPct = startPct;
  }
  return pills;
}

export default function Waveform({ peaks, position, duration, beats, sections, marks, onSeek, label = "Track position", disabled = false }) {
  const ref = useRef(null);
  const cache = useRef(null);
  const [hover, setHover] = useState(null);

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
    const markKey = marks?.map((m) => `${m.tag}@${m.at.toFixed(2)}`).join("|") || "";
    if (!k || k.peaks !== peaks || k.beats !== beats || k.duration !== duration || k.w !== w || k.h !== h
        || k.sections !== sections || k.markKey !== markKey) {
      cache.current = { peaks, beats, duration, w, h, sections, markKey,
        layer: renderStatic(w, h, dpr, bands, beats, duration, sections, marks) };
    }
    ctx.drawImage(cache.current.layer, 0, 0);
    if (duration) {
      const x = Math.max(0, Math.min(w, (position / duration) * w));
      ctx.fillStyle = "rgba(3, 4, 10, 0.62)"; // dim what has already played
      ctx.fillRect(0, 0, x, h);
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(x - dpr, 0, dpr * 2, h);
    }
  }, [peaks, position, duration, beats, sections, marks]);

  const pills = useMemo(() => computeSectionPills(sections, duration), [sections, duration]);
  const part = sectionAt(sections, position);
  const hoveredPart = hover ? sectionAt(sections, hover.time) : null;
  const hoveredPartLabel = hoveredPart ? (SECTION_SHORT[hoveredPart.label] || hoveredPart.label.toUpperCase()) : null;

  return (
    <div className="wave-box">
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
        aria-valuetext={`${clock(position)} of ${clock(duration)}${part ? `, ${part.label}` : ""}`}
        onClick={(e) => {
          if (disabled) return;
          const r = e.currentTarget.getBoundingClientRect();
          onSeek(((e.clientX - r.left) / r.width) * duration);
        }}
        onMouseMove={(e) => {
          if (disabled || !duration) return;
          const r = e.currentTarget.getBoundingClientRect();
          if (!r.width) return;
          const ratio = Math.max(0, Math.min(1, (e.clientX - r.left) / r.width));
          setHover({ ratio, time: ratio * duration });
        }}
        onMouseLeave={() => setHover(null)}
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
      {!disabled && pills.length > 0 && (
        <div className="wave-sections" aria-hidden="true">
          {pills.map((p) => (
            <span
              key={p.key}
              className="wave-section-pill"
              data-part={p.part}
              style={{ left: `${p.leftPct.toFixed(2)}%`, borderColor: p.color, color: p.color }}
            >
              {p.label}
            </span>
          ))}
        </div>
      )}
      {!disabled && hover && (
        <>
          <div
            className="wave-hover-line"
            aria-hidden="true"
            style={{ left: `${(hover.ratio * 100).toFixed(2)}%` }}
          />
          <div
            className="wave-tooltip"
            aria-hidden="true"
            style={{ left: `${Math.max(10, Math.min(90, hover.ratio * 100)).toFixed(2)}%` }}
          >
            <span>{clock(hover.time)}</span>
            {hoveredPartLabel && (
              <>
                <span className="wave-tooltip-sep">·</span>
                <span style={{ color: SECTION_COLORS[hoveredPart.label] || undefined }}>
                  {hoveredPartLabel}
                </span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
