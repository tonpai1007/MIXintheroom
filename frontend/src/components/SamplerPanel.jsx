import React from "react";

const PAD_KEYS = ["Q", "W", "E", "R", "A", "S", "D", "F"];

export default function SamplerPanel({
  activeDeck,
  slices,
  activePad = null,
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
        <span className="hint">Fire one-shot slices — keys Q W E R A S D F</span>
      </div>
      <div className="sampler">
        <button onClick={() => makeSlices(activeDeck)} disabled={!ready}>
          SLICE DECK {activeDeck === 0 ? "A" : "B"}
        </button>
        <div className="pads">
          {Array.from({ length: 8 }, (_, i) => (
            <button
              key={i}
              disabled={!slices[i]}
              className={activePad === i ? "hit" : ""}
              aria-label={`Play slice ${i + 1} (key ${PAD_KEYS[i]})`}
              onMouseDown={() => triggerPad(i)}
              onKeyDown={(e) => {
                if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
                  e.preventDefault();
                  triggerPad(i);
                }
              }}
            >
              <span>{i + 1}</span>
              <kbd className="pad-key">{PAD_KEYS[i]}</kbd>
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
