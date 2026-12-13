import React from "react";
import CamelotWheel from "../CamelotWheel.jsx";

function HarmonicPanel({
  targetKey,
  activeBpm,
  activeCamelot,
  wheelKey,
  setWheelKey,
  suggestions,
  loadTrack,
}) {
  return (
    <section className={`harmonic ${targetKey ? "" : "idle"}`}>
      <div className="harmonic-head">
        <strong>Harmonic select</strong>
        <span className="hint">
          {targetKey
            ? `Mixing from ${targetKey}${activeBpm ? ` at ${Math.round(activeBpm)} BPM` : ""}`
            : "Load a track on the active deck to get suggestions"}
        </span>
        {wheelKey && (
          <button onClick={() => setWheelKey(null)}>Follow deck</button>
        )}
      </div>
      <div className="harmonic-body">
        <CamelotWheel
          current={activeCamelot}
          selected={wheelKey}
          bpm={activeBpm}
          onPick={(code) => setWheelKey((cur) => (cur === code ? null : code))}
        />
        <div className="suggestions">
          {suggestions.map(({ track: t, bpmDelta }) => (
            <div className="suggestion" key={t.id}>
              <div className="suggestion-main">
                <span className="track-title" title={t.title || t.id}>{t.title || t.id}</span>
                <span className="track-sub">{t.artist || t.uploader || t.id}</span>
              </div>
              <div className="track-tags">
                <span className="badge key">{t.camelot || t.key || "?"}</span>
                {t.bpm ? <span className="badge bpm">{Math.round(t.bpm)} BPM</span> : null}
                {bpmDelta != null ? <span className="badge">{Math.round(bpmDelta)} Δ</span> : null}
              </div>
              <div className="track-actions">
                <button onClick={() => loadTrack(t, 0)} disabled={!t.size} aria-label={`Load ${t.title || t.id} to deck A`} title={!t.size ? "Audio file missing" : "Load to deck A"}>TO A</button>
                <button onClick={() => loadTrack(t, 1)} disabled={!t.size} aria-label={`Load ${t.title || t.id} to deck B`} title={!t.size ? "Audio file missing" : "Load to deck B"}>TO B</button>
              </div>
            </div>
          ))}
          {!suggestions.length && (
            <div className="suggestions-note">
              {targetKey ? (
                <>
                  <strong>No compatible tracks yet</strong>
                  <span>Add more analyzed tracks, or pick another key on the wheel.</span>
                </>
              ) : (
                <>
                  <strong>No active key</strong>
                  <span>Load a track on either deck. The wheel and suggestions follow the active deck.</span>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

// Memoized alongside the stable loadTrack handler App passes in.
export default React.memo(HarmonicPanel);
