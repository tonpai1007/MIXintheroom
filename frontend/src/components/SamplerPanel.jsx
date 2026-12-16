import React from "react";

export default function SamplerPanel({
  activeDeck,
  slices,
  dual,
  ready,
  makeSlices,
  triggerPad,
  setDual,
}) {
  return (
    <section className="sampler-panel">
      <div className="section-head">
        <strong>Slice sampler</strong>
        <span className="hint">Fire one-shot slices from the active deck</span>
      </div>
      <div className="sampler">
        <button onClick={() => makeSlices(activeDeck)} disabled={!ready}>
          SLICE DECK {activeDeck === 0 ? "A" : "B"}
        </button>
        <div className="pads">
          {Array.from({ length: 8 }, (_, i) => (
            <button key={i} disabled={!slices[i]} aria-label={`Play slice ${i + 1}`} 
              onMouseDown={() => triggerPad(i)}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
                  e.preventDefault();
                  triggerPad(i);
                }
              }}
            >
              {i + 1}
            </button>
          ))}
        </div>
        <button className={dual ? "on" : ""} onClick={() => setDual(!dual)} disabled={!ready}>
          DUAL PADS
        </button>
      </div>
    </section>
  );
}
