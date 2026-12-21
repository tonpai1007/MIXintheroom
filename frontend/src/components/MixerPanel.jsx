import React, { useEffect, useRef } from "react";

function phaseLabel(mixProgress) {
  const phase = String(mixProgress?.phase || "").toLowerCase();
  const style = String(mixProgress?.style || "").toLowerCase();
  if (phase === "cue") return "CUE";
  if (phase === "blend") return "BLEND";
  if (phase === "swap") {
    if (style === "vocal-swap") return "VOCAL SWAP";
    if (style === "filter") return "FILTER SWEEP";
    if (style === "smooth") return "GLIDE";
    return "BASS SWAP";
  }
  if (phase === "finish") return "GLIDE";
  return phase ? phase.toUpperCase() : "BLEND";
}

export default function MixerPanel({
  cross,
  ready,
  applyCross,
  keyA,
  keyB,
  harmonicMix,
  masterVol,
  setMasterGain,
  deckGains,
  setChannelGain,
  linked,
  setLinked,
  recording,
  recSecs,
  toggleRecord,
  fmtClock,
  activeDeck,
  autoMixing,
  startAutoMix,
  autoDj,
  setAutoDj,
  mixStyle,
  setMixStyle,
  recBlob,
  exporting,
  downloadRecording,
  discardRecording,
  meterTap = null,
  mixProgress = null,
  queuedTrack = null,
  onSkipQueue = null,
}) {
  const mixMeterRef = useRef(null);
  const kickMeterRef = useRef(null);

  useEffect(() => {
    const mixEl = mixMeterRef.current;
    const kickEl = kickMeterRef.current;
    if (!meterTap || typeof meterTap.getLevels !== "function") {
      if (mixEl) mixEl.style.transform = "scaleX(0.05)";
      if (kickEl) kickEl.style.transform = "scaleX(0.02)";
      return;
    }
    let rafId = 0;
    const tick = () => {
      const levels = meterTap.getLevels();
      const mix = Math.max(0.02, Math.min(1, Number(levels?.mix) || 0));
      const kick = Math.max(0.02, Math.min(1, Number(levels?.kick) || 0));
      if (mixMeterRef.current) {
        mixMeterRef.current.style.transform = `scaleX(${mix.toFixed(3)})`;
      }
      if (kickMeterRef.current) {
        kickMeterRef.current.style.transform = `scaleX(${kick.toFixed(3)})`;
      }
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(rafId);
  }, [meterTap]);

  const progressPct = mixProgress
    ? Math.max(0, Math.min(1, Number(mixProgress.progress) || 0))
    : 0;
  const queuedTitle = queuedTrack?.title || queuedTrack?.filename || "";

  return (
    <section className="mixer">
      <div className="mixer-head">
        <strong>Mixer</strong>
        <span className="hint">A / B blend</span>
      </div>
      <div className="mix-status">
        <span className="badge key">A {keyA || "—"}</span>
        <span className={`compat ${harmonicMix === null ? "" : harmonicMix ? "ok" : "bad"}`}>
          {harmonicMix === null
            ? "Load both decks"
            : harmonicMix ? "Harmonic keys" : "Key clash"}
        </span>
        <span className="badge key">B {keyB || "—"}</span>
      </div>
      <label className="crossfader">
        <span className="xf-head">
          <b>A</b>
          <span>{Math.round((1 - cross) * 100)}% / {Math.round(cross * 100)}%</span>
          <b>B</b>
        </span>
        <input
          type="range" min="0" max="1" step="0.01" value={cross}
          disabled={!ready}
          onChange={(e) => ready && applyCross(parseFloat(e.target.value))}
        />
      </label>
      <div className="master">
        <span className="group-label">OUTPUT</span>
        <div className="meter-row">
          <span>MIX</span>
          <div className="meter"><i ref={mixMeterRef} className={meterTap ? "live" : undefined} /></div>
        </div>
        <div className="meter-row">
          <span>KICK</span>
          <div className="meter"><i ref={kickMeterRef} className={meterTap ? "kick live" : "kick"} /></div>
        </div>
        <label className="level">
          <span>MASTER</span>
          <input
            type="range" min="0" max="1" step="0.01" value={masterVol}
            disabled={!ready}
            onChange={(e) => setMasterGain(parseFloat(e.target.value))}
          />
          <b>{Math.round(masterVol * 100)}%</b>
        </label>
      </div>
      <div className="channel-levels">
        <span className="group-label">CHANNEL LEVEL</span>
        {[0, 1].map((i) => (
          <label className="level" key={i}>
            <span>{i === 0 ? "A" : "B"}</span>
            <input
              type="range" min="0" max="1" step="0.01" value={deckGains[i]}
              disabled={!ready}
              onChange={(e) => setChannelGain(i, parseFloat(e.target.value))}
            />
            <b>{Math.round(deckGains[i] * 100)}%</b>
          </label>
        ))}
      </div>
      <div className="mixer-actions">
        <button className={linked ? "on" : ""} onClick={() => setLinked(!linked)} disabled={!ready}>
          LINK EQ + TEMPO
        </button>
        <button
          className={recording ? "on rec" : ""}
          onClick={toggleRecord}
          disabled={!ready}
          title="Record the master mix and download it"
        >
          {recording ? `STOP ${fmtClock(recSecs)}` : "REC"}
        </button>
      </div>
      <span className="hint">
        {linked
          ? "One EQ and tempo control moves both decks"
          : `Controls: deck ${activeDeck === 0 ? "A" : "B"}`}
      </span>
      <div className="mixer-actions">
        <button className={autoDj ? "on" : ""} onClick={() => setAutoDj(!autoDj)} disabled={!ready}>
          {autoDj ? "AUTO-DJ ON" : "AUTO-DJ"}
        </button>
        <select
          aria-label="AutoMix transition style"
          value={mixStyle}
          disabled={!ready || autoMixing}
          onChange={(e) => setMixStyle(e.target.value)}
        >
          <option value="auto">Auto (Smart)</option>
          <option value="bass-swap">Bass Swap</option>
          <option value="filter">Filter Sweep</option>
          <option value="smooth">Smooth Fade</option>
          <option value="vocal-swap">Vocal Swap</option>
        </select>
      </div>
      <button className="primary automix" onClick={() => startAutoMix()} disabled={!ready || autoMixing}>
        {autoMixing ? "Mixing…" : "AUTOMIX · 8 BARS"}
      </button>
      {mixProgress && (
        <div className="mix-progress" role="status" aria-live="polite">
          <div className="mix-progress-head">
            <span className="mix-progress-bar-count">
              BAR {mixProgress.bar} / {mixProgress.totalBars}
            </span>
            <span className="mix-progress-phase">{phaseLabel(mixProgress)}</span>
          </div>
          <div className="mix-progress-track">
            <span style={{ transform: `scaleX(${progressPct.toFixed(4)})` }} />
          </div>
        </div>
      )}
      {autoDj && queuedTrack && (
        <div className="up-next">
          <span className="up-next-label">UP NEXT</span>
          <span className="up-next-title" title={queuedTitle}>{queuedTitle}</span>
          {onSkipQueue && (
            <button
              type="button"
              className="up-next-skip"
              onClick={() => onSkipQueue()}
              disabled={!ready || autoMixing}
              title="Skip queued track and preload next harmonic match"
            >
              SKIP
            </button>
          )}
        </div>
      )}
      {recBlob && (
        <div className="rec-export">
          <span className="group-label">Last take</span>
          <button onClick={() => downloadRecording("wav")} disabled={!!exporting}>
            {exporting === "wav" ? "Encoding WAV…" : "WAV"}
          </button>
          <button onClick={() => downloadRecording("mp3")} disabled={!!exporting}>
            {exporting === "mp3" ? "Encoding MP3…" : "MP3"}
          </button>
          <button onClick={() => downloadRecording("webm")} disabled={!!exporting}>WebM</button>
          <button
            className="danger"
            onClick={discardRecording}
            disabled={!!exporting}
          >Discard</button>
        </div>
      )}
    </section>
  );
}
