import React, { useEffect, useRef } from "react";

const WINDOW_SEC = 4; // +-4 seconds around center playhead

function buildBarSet(bars) {
  const arr = Array.isArray(bars) ? bars : [];
  return arr;
}

function isDownbeat(beatTime, bars) {
  if (!bars.length) return false;
  // Binary search for nearest bar timestamp
  let lo = 0;
  let hi = bars.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const diff = bars[mid] - beatTime;
    if (Math.abs(diff) <= 0.04) return true;
    if (diff < 0) lo = mid + 1;
    else hi = mid - 1;
  }
  return false;
}

function nearestBeatOffsetSec(beats, pos, rate) {
  if (!beats?.length) return null;
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < pos) lo = mid + 1;
    else hi = mid;
  }
  let best = beats[lo] - pos;
  if (lo > 0) {
    const prev = beats[lo - 1] - pos;
    if (Math.abs(prev) < Math.abs(best)) best = prev;
  }
  return best / (rate || 1);
}

function drawLane(ctx, w, y0, laneH, dpr, deck, analysis, color) {
  const beats = analysis?.beats;
  if (!deck?.buffer || !beats?.length) return;
  const bars = buildBarSet(analysis?.bars);
  const pos = deck.position();
  const rate = deck.rate || 1;
  const halfW = w / 2;
  const pxPerSec = halfW / WINDOW_SEC;

  // Find first beat within visible window
  const minT = pos - WINDOW_SEC * rate - 0.1;
  const maxT = pos + WINDOW_SEC * rate + 0.1;
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < minT) lo = mid + 1;
    else hi = mid;
  }

  for (let i = lo; i < beats.length; i++) {
    const b = beats[i];
    if (b > maxT) break;
    const dt = (b - pos) / rate;
    const x = Math.round(halfW + dt * pxPerSec);
    if (x < 0 || x > w) continue;

    const down = isDownbeat(b, bars);
    const tickH = Math.round(laneH * (down ? 0.84 : 0.48));
    const tickW = Math.max(1, Math.round((down ? 2.2 : 1) * dpr));
    const y = y0 + Math.round((laneH - tickH) / 2);

    ctx.fillStyle = color;
    ctx.globalAlpha = down ? 0.98 : 0.52;
    ctx.fillRect(x - Math.floor(tickW / 2), y, tickW, tickH);
  }
  ctx.globalAlpha = 1;
}

export default function BeatGridStrip({ deckA, deckB, analysisA, analysisB }) {
  const canvasRef = useRef(null);
  const deltaRef = useRef(null);

  const playingA = Boolean(deckA?.playing);
  const playingB = Boolean(deckB?.playing);
  const isAnimating = playingA || playingB;

  useEffect(() => {
    let rafId = 0;

    const renderFrame = () => {
      const c = canvasRef.current;
      if (c) {
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.round(c.clientWidth * dpr);
        const h = Math.round(c.clientHeight * dpr);
        if (w > 0 && h > 0) {
          if (c.width !== w) c.width = w;
          if (c.height !== h) c.height = h;
          const ctx = c.getContext("2d");
          ctx.clearRect(0, 0, w, h);

          const midY = Math.round(h / 2);
          const halfW = Math.round(w / 2);

          // Center divider + 1s reference ticks
          ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
          ctx.fillRect(0, midY, w, Math.max(1, Math.round(dpr * 0.75)));
          const pxPerSec = halfW / WINDOW_SEC;
          ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
          for (let s = -3; s <= 3; s++) {
            if (s === 0) continue;
            const tx = Math.round(halfW + s * pxPerSec);
            ctx.fillRect(tx, midY - Math.round(3 * dpr), Math.max(1, Math.round(dpr * 0.75)), Math.round(6 * dpr));
          }

          // Top half: Deck A (cyan), Bottom half: Deck B (magenta)
          drawLane(ctx, w, 0, midY, dpr, deckA, analysisA, "rgb(120, 245, 255)");
          drawLane(ctx, w, midY, h - midY, dpr, deckB, analysisB, "rgb(255, 45, 149)");

          // Fixed center playhead
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(halfW - Math.max(1, Math.round(dpr * 0.75)), 0, Math.max(2, Math.round(dpr * 1.5)), h);
        }
      }

      // Update phase delta readout directly via DOM ref (zero React re-renders)
      const el = deltaRef.current;
      if (el) {
        if (deckA?.playing && deckB?.playing && analysisA?.beats?.length && analysisB?.beats?.length) {
          const offA = nearestBeatOffsetSec(analysisA.beats, deckA.position(), deckA.rate || 1);
          const offB = nearestBeatOffsetSec(analysisB.beats, deckB.position(), deckB.rate || 1);
          if (offA != null && offB != null) {
            const bpm = analysisA.bpm || analysisB.bpm || 120;
            const period = 60 / (bpm * (deckA.rate || 1));
            let diff = Math.abs(offA - offB);
            if (period > 0 && diff > period / 2) diff = Math.abs(period - diff);
            const ms = Math.round(diff * 1000);
            if (ms <= 15) {
              el.textContent = "LOCKED";
              el.classList.add("locked");
            } else {
              el.textContent = `${ms} MS`;
              el.classList.remove("locked");
            }
          } else {
            el.textContent = "STANDBY";
            el.classList.remove("locked");
          }
        } else {
          el.textContent = "STANDBY";
          el.classList.remove("locked");
        }
      }
    };

    renderFrame();
    if (!isAnimating) return;

    const loop = () => {
      renderFrame();
      rafId = requestAnimationFrame(loop);
    };
    rafId = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(rafId);
  }, [deckA, deckB, analysisA, analysisB, isAnimating]);

  return (
    <section className="beatgrid-strip" aria-label="Dual-lane beatgrid alignment">
      <div className="beatgrid-head">
        <span className="mix-eyebrow">BEATGRID ALIGNMENT</span>
        <div className="beatgrid-legend">
          <span className="lane-a">DECK A</span>
          <span className="lane-b">DECK B</span>
          <span ref={deltaRef} className="beatgrid-delta">STANDBY</span>
        </div>
      </div>
      <canvas ref={canvasRef} className="beatgrid-canvas" />
    </section>
  );
}
