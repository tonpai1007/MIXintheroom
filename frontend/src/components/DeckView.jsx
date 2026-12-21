import React, { useState } from "react";
import LiveWave from "./LiveWave.jsx";

const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

// The part of the song a hot cue sits at, when it sits at the start of one.
const cuePart = (sections, t) =>
  t == null ? null : sections?.find((s) => Math.abs(s.start - t) < 0.05)?.label || null;
const SHORT = { intro: "INTRO", build: "BUILD", drop: "DROP", breakdown: "BRK", groove: "GRV", outro: "OUT" };

function DeckView({ index, deck, analysis, waveform, active, onActivate, onAnalyze, onSync, hotCues, setHotCues, sections, marks, mixHint, onSeparate, separating, stemNames, stemMix, onStem, onStemVolume, eq, onEq, onRate, autoMixTo }) {
  const [, force] = useState(0);
  const [fx, setFx] = useState({ filter: 0, echo: 0 });
  const dur = deck.duration || analysis?.duration || 1;

  const rerender = () => force((x) => x + 1);

  const camelot = analysis?.camelot;
  const hasTrack = !!deck.buffer;
  const db = (v) => `${v > 0 ? "+" : ""}${v}`;

  const nudge = (dir) => {
    if (deck.bpm && typeof deck.beatJump === "function") {
      deck.beatJump(dir * 0.25);
    } else {
      deck.seek(deck.position() + dir * 0.04);
    }
    rerender();
  };

  return (
    <div
      className={`deck ${index === 0 ? "deck-a" : "deck-b"} ${active ? "active" : ""} ${hasTrack ? "" : "empty"}`}
      onClick={onActivate}
      onFocus={onActivate}
    >
      <div className="deck-head">
        <span className="deck-id">{index === 0 ? "A" : "B"}</span>
        <strong title={deck.title || undefined}>{deck.title || `Deck ${index === 0 ? "A" : "B"}`}</strong>
        <span className="meta">
          {analysis ? `${Math.round(analysis.bpm ?? 0)} BPM · ${analysis.key}` : hasTrack ? "No analysis yet" : "Empty"}
          {camelot && <b className="camelot"> · {camelot}</b>}
        </span>
        <button className="deck-analyze" onClick={onAnalyze} disabled={!hasTrack}>Analyze</button>
      </div>
      {autoMixTo === index && (
        <div className="automix-cue">AUTOMIX → deck {index === 0 ? "B" : "A"}</div>
      )}
      {mixHint && (
        <div className="mix-hint" role="status">
          <span className="group-label">MIX IN</span>
          {mixHint.blendAt != null && (
            <span>play at {mixHint.leadName} <b>{clock(mixHint.blendAt)}</b> (its outro)</span>
          )}
          {mixHint.dropAt != null && (
            <span>or at {mixHint.leadName} <b className="drop">{clock(mixHint.dropAt)}</b> so this drop lands there</span>
          )}
          {mixHint.keys && (
            <span className={`keys ${mixHint.keys}`}>{mixHint.keys === "match" ? "keys match" : "key clash"}</span>
          )}
        </div>
      )}
      <LiveWave
        deck={deck}
        peaks={waveform}
        duration={dur}
        beats={analysis?.beats}
        sections={sections}
        marks={marks}
        label={`Deck ${index === 0 ? "A" : "B"} position`}
        disabled={!hasTrack}
        onSeek={(s) => { deck.seek(s); rerender(); }}
      >
        {!hasTrack && (
          <div className="deck-empty">
            <span>No track loaded</span>
            <em>Choose a track from the library</em>
          </div>
        )}
      </LiveWave>
      <div className="transport">
        <div className="transport-buttons">
          <button
            className={`play ${deck.playing ? "on" : ""}`}
            disabled={!hasTrack}
            onClick={() => { deck.toggle(); rerender(); }}
            title="Play or pause"
          >
            {deck.playing ? "PAUSE" : "PLAY"}
          </button>
          <button disabled={!hasTrack} onClick={() => { deck.seek(0); rerender(); }} title="Return to start">CUE</button>
          <div className="sync-nudge">
            <button
              type="button"
              className="nudge"
              disabled={!hasTrack}
              onClick={() => nudge(-1)}
              aria-label="Nudge beat backward"
              title="Nudge phase back (-1/4 beat)"
            >-</button>
            <button onClick={() => onSync(index)} disabled={!hasTrack || !deck.bpm}>SYNC</button>
            <button
              type="button"
              className="nudge"
              disabled={!hasTrack}
              onClick={() => nudge(1)}
              aria-label="Nudge beat forward"
              title="Nudge phase forward (+1/4 beat)"
            >+</button>
          </div>
          <button
            className={deck.keyLock ? "on" : ""}
            onClick={async () => { await deck.setKeyLock(!deck.keyLock); rerender(); }}
            disabled={!hasTrack}
            title="Key-lock: keep pitch steady when changing tempo"
          >KEY LOCK</button>
        </div>
        <label className="tempo">
          <span>TEMPO <b>{deck.rate.toFixed(2)}×</b></span>
          <input
            type="range" min="0.5" max="1.5" step="0.01" value={deck.rate}
            disabled={!hasTrack}
            onChange={(e) => { onRate(parseFloat(e.target.value)); rerender(); }}
          />
        </label>
      </div>
      <div className="control-group">
        <span className="group-label">EQ</span>
        <div className="eq">
          {["low", "mid", "high"].map((b) => (
            <label key={b}>
              <span>{b.toUpperCase()}</span>
              <input
                type="range" min="-24" max="24" step="1" value={eq[b]}
                disabled={!hasTrack}
                onChange={(e) => onEq(b, parseInt(e.target.value))}
              />
              <b>{db(eq[b])} dB</b>
            </label>
          ))}
        </div>
      </div>
      <div className="control-group">
        <span className="group-label">FX</span>
        <div className="fx">
          <label>
            <span>FILTER <b>{fx.filter === 0 ? "BYPASS" : `${fx.filter > 0 ? "HP" : "LP"} ${Math.abs(Math.round(fx.filter * 100))}%`}</b></span>
            <input
              type="range" min="-1" max="1" step="0.01" value={fx.filter}
              disabled={!hasTrack}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setFx((f) => ({ ...f, filter: v }));
                deck.setFilter?.(v);
              }}
              onDoubleClick={() => { setFx((f) => ({ ...f, filter: 0 })); deck.setFilter?.(0); }}
              title="Lowpass left, highpass right, center = bypass (double-click to reset)"
            />
          </label>
          <label>
            <span>ECHO <b>{Math.round(fx.echo * 100)}%</b></span>
            <input
              type="range" min="0" max="1" step="0.01" value={fx.echo}
              disabled={!hasTrack}
              onChange={(e) => {
                const v = parseFloat(e.target.value);
                setFx((f) => ({ ...f, echo: v }));
                deck.setEcho?.(v);
              }}
              onDoubleClick={() => { setFx((f) => ({ ...f, echo: 0 })); deck.setEcho?.(0); }}
              title="Delay send with feedback (double-click to reset)"
            />
          </label>
        </div>
      </div>
      <div className="loop-row">
        <div className="loop-group">
          <span className="group-label">LOOP</span>
          <div className="segmented">
            {[1, 2, 4, 8].map((b) => (
              <button
                key={b}
                className={deck.loop?.beats === b ? "on" : ""}
                disabled={!deck.bpm}
                onClick={() => { deck.setLoop(b); rerender(); }}
                title={`${b}-beat loop, snapped to the beat grid`}
              >{b}</button>
            ))}
            <button className="exit" disabled={!deck.loop} onClick={() => { deck.clearLoop(); rerender(); }}>EXIT</button>
          </div>
        </div>
        <div className="loop-group">
          <span className="group-label">BEAT JUMP</span>
          <div className="segmented">
            {[-4, -1, 1, 4].map((b) => (
              <button
                key={b}
                disabled={!deck.bpm}
                onClick={() => { deck.beatJump(b); rerender(); }}
                title={`${b > 0 ? "Forward" : "Back"} ${Math.abs(b)} beat${Math.abs(b) === 1 ? "" : "s"}`}
              >{b > 0 ? `+${b}` : b}</button>
            ))}
          </div>
        </div>
      </div>
      <div className="group-head">
        <span className="group-label">HOT CUES</span>
        <span className="hint">Shift-click a pad to overwrite</span>
      </div>
      <div className="hotcues">
        {Array.from({ length: 8 }, (_, i) => (
          <button
            key={i}
            disabled={!hasTrack}
            aria-label={`Hot cue ${i + 1}${cuePart(sections, hotCues[i]) ? `, ${cuePart(sections, hotCues[i])}` : ""}`}
            className={hotCues[i] != null ? "set" : ""}
            data-part={cuePart(sections, hotCues[i]) || undefined}
            title={hotCues[i] != null ? `${cuePart(sections, hotCues[i]) || "Cue"} at ${clock(hotCues[i])}` : "Set a hot cue here"}
            onClick={(e) => {
              const next = { ...hotCues };
              if (e.shiftKey) { next[i] = deck.position(); }
              else if (next[i] != null) { deck.seek(next[i]); }
              else { next[i] = deck.position(); }
              setHotCues(next); rerender();
            }}
          >
            {i + 1}{hotCues[i] != null ? ` ${SHORT[cuePart(sections, hotCues[i])] || hotCues[i].toFixed(1)}` : ""}
          </button>
        ))}
      </div>
      <div className="stems">
        <span className="group-label">STEMS</span>
        <button onClick={() => onSeparate(index)} disabled={!hasTrack || separating}>
          {separating ? "Separating…" : stemNames.length ? "Reseparate" : "Separate stems"}
        </button>
        {stemNames.length > 0 ? (
          <div className="stem-pads">
            <button
              className={!deck.activeStem ? "on" : ""}
              onClick={() => { deck.setStem(null); onStem(null); rerender(); }}
              title="Hear all stems"
            >Full</button>
            {stemNames.map((s) => (
              <button
                key={s}
                className={deck.activeStem === s ? "on" : ""}
                onClick={async () => { await deck.setStem(s); onStem(s); rerender(); }}
                title={`Solo ${s}`}
              >{s}</button>
            ))}
          </div>
        ) : (
          <span className="hint">Vocals, drums, bass, other — CPU, slow</span>
        )}
      </div>

      {stemNames.length > 0 && (
        <div className="stem-mixer">
          {stemNames.map((name) => {
            const value = stemMix?.[name] ?? 1;
            return (
              <div className="stem-row" key={name}>
                <span className="stem-name">{name}</span>
                <input
                  type="range" min="0" max="1" step="0.01" value={value}
                  aria-label={`${name} level`}
                  onChange={(e) => { onStemVolume(name, parseFloat(e.target.value)); rerender(); }}
                />
                <span className="stem-val">{Math.round(value * 100)}</span>
                <button
                  className={value === 0 ? "on" : ""}
                  onClick={() => { onStemVolume(name, value === 0 ? 1 : 0); rerender(); }}
                  title={value === 0 ? "Unmute this stem" : "Mute this stem"}
                >{value === 0 ? "MUTED" : "MUTE"}</button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// Memoized: the deck object is mutable, so App passes `version` (its deckState
// counter) to re-render on transport changes; every handler prop is stable.
export default React.memo(DeckView);
