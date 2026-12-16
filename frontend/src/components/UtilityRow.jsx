import React from "react";

export default function UtilityRow({
  canvasRef,
  visualOn,
  visualBusy,
  ready,
  toggleVisuals,
  nextVisual,
  signalVisual,
  visualAuto,
  toggleVisualAuto,
  visualCue,
  fullscreenVisual,
  videoRec,
  toggleVideoRec,
  videoTitle,
  toggleVideoTitle,
  midi,
  connectMidi,
  focusMode = false,
}) {
  return (
    <div className={`utility-row ${focusMode ? "focus" : ""}`}>
      <section className={`visuals ${visualOn ? "on" : "off"}`}>
        <div className="visuals-head">
          <strong>Visuals</strong>
          <button
            className={visualOn ? "on" : ""}
            onClick={toggleVisuals}
            disabled={!ready || visualBusy}
          >
            {visualBusy ? "Loading…" : visualOn ? "VISUALS ON" : "VISUALS OFF"}
          </button>
          <button onClick={signalVisual} disabled={!visualOn} title="Live waveform, spectrum ring and kick pulse">SIGNAL</button>
          <button onClick={nextVisual} disabled={!visualOn} title="Random MilkDrop preset, with the live waveform and bass push added">NEXT VISUAL</button>
          <button className={visualAuto ? "on" : ""} onClick={toggleVisualAuto} disabled={!visualOn} aria-pressed={visualAuto} title="Let the visuals follow the song: a planned visual for each part of the track, or a change every 16 bars until its plan is ready">AUTO</button>
          <button onClick={fullscreenVisual} disabled={!visualOn} title="Show the visuals full screen (Esc to leave)">FULL SCREEN</button>
          <button className={videoRec ? "on" : ""} onClick={toggleVideoRec} disabled={!visualOn} aria-pressed={videoRec} title="Record the visuals with the master mix as a 1080p video file">{videoRec ? "STOP VIDEO" : "REC VIDEO"}</button>
          <label className="video-title" title="Show the playing track's title along the bottom of the recorded video">
            <input type="checkbox" checked={!!videoTitle} onChange={toggleVideoTitle} disabled={!visualOn} />
            TITLE
          </label>
          {visualAuto && visualCue ? (
            <span className="hint" title={`${visualCue.preset}${visualCue.why ? ` (${visualCue.why})` : ""}`}>
              {visualCue.source === "claude" ? "Directed by Claude" : "Directed locally"}: {visualCue.label}
            </span>
          ) : (
            <span className="hint">Driven by the live sound, the beat grid, both decks, stems and key</span>
          )}
        </div>
        <canvas ref={canvasRef} className={`visual-canvas ${videoRec ? "recording" : ""}`} aria-label="Audio-reactive visuals" />
      </section>

      {!focusMode && <section className="midi">
        <div className="midi-head">
          <strong>MIDI Controller</strong>
          <button onClick={connectMidi} disabled={!ready || midi.status === "ready"}>
            {midi.status === "ready" ? "Connected" : "Connect"}
          </button>
          <span className="midi-status">{midi.status}</span>
        </div>
        {midi.inputs.length > 0 && (
          <div className="midi-inputs">Inputs: {midi.inputs.join(", ")}</div>
        )}
        {midi.status === "unsupported" && (
          <div className="hint">This browser lacks Web MIDI. Use Chrome/Edge over HTTPS or localhost.</div>
        )}
      </section>}
    </div>
  );
}
